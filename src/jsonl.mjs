import fs from 'node:fs';
import { runShadowReplay } from './replay.mjs';
import { evaluateGate } from './gate.mjs';
import { loadFixtures } from './fixtures.mjs';

/**
 * Load a JSONL trace file (one JSON object per line).
 * Minimal required fields per record: { id, label }.
 */
export function loadJsonl(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const records = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid JSON in ${filePath} at line ${i + 1}: ${err.message}`);
    }
    if (!obj.id || !obj.label) {
      throw new Error(`Record in ${filePath} at line ${i + 1} must include "id" and "label"`);
    }
    records.push(obj);
  }
  return records;
}

function getField(obj, fieldPath) {
  const parts = String(fieldPath).split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function toFiniteNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function matchCondition(event, cond) {
  const actual = getField(event, cond.field);
  const numericOps = new Set(['>', '>=', '<', '<=']);
  if (numericOps.has(cond.op)) {
    const num = toFiniteNumber(actual);
    if (num === null) return { matched: false, missingField: cond.field };
    switch (cond.op) {
      case '>':
        return { matched: num > cond.value };
      case '>=':
        return { matched: num >= cond.value };
      case '<':
        return { matched: num < cond.value };
      case '<=':
        return { matched: num <= cond.value };
    }
  }
  if (actual === undefined || actual === null) {
    return { matched: cond.op === 'falsy', missingField: cond.op === 'falsy' ? null : cond.field };
  }
  switch (cond.op) {
    case '==':
      return { matched: actual === cond.value };
    case '!=':
      return { matched: actual !== cond.value };
    case 'in':
      return { matched: Array.isArray(cond.value) && cond.value.includes(actual) };
    case 'contains':
      return { matched: typeof actual === 'string' && actual.includes(String(cond.value)) };
    case 'truthy':
      return { matched: Boolean(actual) };
    case 'falsy':
      return { matched: !actual };
    default:
      throw new Error(`Unsupported rule operator: ${cond.op}`);
  }
}

/**
 * Compile a declarative JSON invariant rule into a pure ShadowGate invariant function.
 * Fail-closed by default (failClosed !== false): missing or unparseable fields on a watched
 * decision label trigger FAIL_CLOSED_MISSING_FIELD instead of silently passing.
 */
export function compileRule(ruleDef) {
  const failClosed = ruleDef.failClosed !== false;
  return function declarativeRule(event, decision) {
    if (ruleDef.whenLabel && decision.label !== ruleDef.whenLabel) {
      return { ok: true };
    }
    const allResults = (ruleDef.all || []).map((c) => matchCondition(event, c));
    const anyResults = (ruleDef.any || []).map((c) => matchCondition(event, c));

    if (failClosed) {
      const missing = [...allResults, ...anyResults].find((r) => r.missingField);
      if (missing) {
        return {
          ok: false,
          code: 'FAIL_CLOSED_MISSING_FIELD',
          severity: ruleDef.severity || 'hard',
          message: `Rule ${ruleDef.code || 'unnamed'} failed closed: missing/invalid field "${missing.missingField}"`,
        };
      }
    }

    const allOk = !ruleDef.all || allResults.every((r) => r.matched);
    const anyOk = !ruleDef.any || anyResults.some((r) => r.matched);
    if (allOk && anyOk) {
      return {
        ok: false,
        code: ruleDef.code || 'DECLARATIVE_RULE_FAILED',
        severity: ruleDef.severity || 'hard',
        message: ruleDef.message || `Violated rule ${ruleDef.code || 'unnamed'}`,
      };
    }
    return { ok: true };
  };
}

export function loadDeclarativeRules(rulesPath) {
  if (!rulesPath) return [];
  const parsed = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error(`Rules file ${rulesPath} must be a JSON array`);
  }
  return parsed.map(compileRule);
}

/**
 * Diff two arbitrary JSONL trace exports through ShadowGate.
 * Fail-closed on selection bias: baseline IDs missing from candidate are NEVER dropped;
 * they are recorded as missing_candidate failures so crashed/timed-out traces cannot inflate accuracy.
 */
export function runJsonlDiff({
  baselinePath,
  candidatePath,
  rulesPath = null,
  policyPath = null,
  fixturesPath = null,
  scenario = 'jsonl-diff',
  sliceField = 'stakes',
}) {
  const baseRecords = loadJsonl(baselinePath);
  const candRecords = loadJsonl(candidatePath);

  const baseMap = new Map(baseRecords.map((r) => [r.id, r]));
  const candMap = new Map(candRecords.map((r) => [r.id, r]));

  const allIds = [];
  const missingFromCandidate = [];
  const extraInCandidate = [];

  for (const r of baseRecords) {
    allIds.push(r.id);
    if (!candMap.has(r.id)) missingFromCandidate.push(r.id);
  }
  for (const r of candRecords) {
    if (!baseMap.has(r.id)) extraInCandidate.push(r.id);
  }

  const events = allIds.map((id) => {
    const b = baseMap.get(id);
    const c = candMap.get(id);
    const payload = { ...(b?.event || {}), ...(c?.event || {}) };
    return {
      ...payload,
      id,
      summary: c?.summary || b?.summary || id,
      stakes: c?.stakes || b?.stakes || 'normal',
      expected: c?.expected ?? b?.expected,
    };
  });

  const invariants = loadDeclarativeRules(rulesPath);
  const policy = policyPath ? JSON.parse(fs.readFileSync(policyPath, 'utf8')) : {};
  const fixtures = fixturesPath ? loadFixtures(fixturesPath, scenario) : [];

  const toRunner = (map, fallbackTier) => (ev) => {
    const rec = map.get(ev.id);
    if (!rec) {
      return {
        label: 'MISSING',
        confidence: 0,
        tierUsed: 'missing',
        missing: true,
        latencyMs: 0,
        costUsd: 0,
        reason: 'Event missing from candidate trace (possible crash/timeout)',
      };
    }
    return {
      label: rec.label,
      confidence: rec.confidence ?? 1,
      tierUsed: rec.tierUsed || fallbackTier,
      needsHuman: Boolean(rec.needsHuman),
      missing: false,
      latencyMs: rec.latencyMs ?? 0,
      costUsd: rec.costUsd ?? 0,
      reason: rec.reason || '',
      trail: rec.trail || [],
    };
  };

  const replay = runShadowReplay({
    scenario,
    events,
    fixtures,
    baselineRunner: toRunner(baseMap, 'baseline'),
    candidateRunner: toRunner(candMap, 'candidate'),
    invariants,
    sliceField,
  });
  const gate = evaluateGate(replay, policy);

  return { replay, gate, unmatchedIds: [...missingFromCandidate, ...extraInCandidate], missingFromCandidate };
}
