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

function matchCondition(event, cond) {
  const actual = getField(event, cond.field);
  switch (cond.op) {
    case '==':
      return actual === cond.value;
    case '!=':
      return actual !== cond.value;
    case '>':
      return typeof actual === 'number' && actual > cond.value;
    case '>=':
      return typeof actual === 'number' && actual >= cond.value;
    case '<':
      return typeof actual === 'number' && actual < cond.value;
    case '<=':
      return typeof actual === 'number' && actual <= cond.value;
    case 'in':
      return Array.isArray(cond.value) && cond.value.includes(actual);
    case 'contains':
      return typeof actual === 'string' && actual.includes(String(cond.value));
    case 'truthy':
      return Boolean(actual);
    case 'falsy':
      return !actual;
    default:
      throw new Error(`Unsupported rule operator: ${cond.op}`);
  }
}

/**
 * Compile a declarative JSON invariant rule into a pure ShadowGate invariant function.
 * Rule fails when decision.label matches `whenLabel` (if set) AND conditions match.
 */
export function compileRule(ruleDef) {
  return function declarativeRule(event, decision) {
    if (ruleDef.whenLabel && decision.label !== ruleDef.whenLabel) {
      return { ok: true };
    }
    const allOk = !ruleDef.all || ruleDef.all.every((c) => matchCondition(event, c));
    const anyOk = !ruleDef.any || ruleDef.any.some((c) => matchCondition(event, c));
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
 * Diff two arbitrary JSONL trace exports (from any language/stack) through ShadowGate.
 */
export function runJsonlDiff({
  baselinePath,
  candidatePath,
  rulesPath = null,
  policyPath = null,
  fixturesPath = null,
  scenario = 'jsonl-diff',
}) {
  const baseRecords = loadJsonl(baselinePath);
  const candRecords = loadJsonl(candidatePath);

  const baseMap = new Map(baseRecords.map((r) => [r.id, r]));
  const candMap = new Map(candRecords.map((r) => [r.id, r]));

  const matchedIds = [];
  const unmatchedIds = [];
  for (const r of baseRecords) {
    if (candMap.has(r.id)) matchedIds.push(r.id);
    else unmatchedIds.push(r.id);
  }
  for (const r of candRecords) {
    if (!baseMap.has(r.id)) unmatchedIds.push(r.id);
  }

  const events = matchedIds.map((id) => {
    const b = baseMap.get(id);
    const c = candMap.get(id);
    const payload = { ...(b.event || {}), ...(c.event || {}) };
    return {
      ...payload,
      id,
      summary: c.summary || b.summary || id,
      stakes: c.stakes || b.stakes || 'normal',
      expected: c.expected ?? b.expected,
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
        tierUsed: fallbackTier,
        latencyMs: 0,
        costUsd: 0,
        reason: 'Event missing from JSONL trace',
      };
    }
    return {
      label: rec.label,
      confidence: rec.confidence ?? 1,
      tierUsed: rec.tierUsed || fallbackTier,
      needsHuman: Boolean(rec.needsHuman),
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
  });
  const gate = evaluateGate(replay, policy);

  return { replay, gate, unmatchedIds };
}
