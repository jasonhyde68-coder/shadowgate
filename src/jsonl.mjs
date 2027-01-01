import fs from 'node:fs';
import { runShadowReplay } from './replay.mjs';
import { evaluateGate } from './gate.mjs';
import { loadFixtures } from './fixtures.mjs';

const given = (v) => v !== undefined && v !== null && v !== '';

/** A number, or a text that is plainly a number. Anything else is null. */
function toFiniteNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Load a JSONL trace file (one JSON object per line).
 * Required per record: id and label. A label may be false or 0, for yes/no and numbered classes.
 * Anything that cannot be read safely stops the run, instead of being guessed at.
 */
export function loadJsonl(filePath) {
  const records = [];
  const seen = new Map();
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const where = `${filePath} at line ${i + 1}`;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid JSON in ${where}: ${err.message}`);
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !given(obj.id) || !given(obj.label)) {
      throw new Error(`Record in ${where} must include "id" and "label"`);
    }
    obj.id = String(obj.id);
    if (seen.has(obj.id)) {
      throw new Error(`Case "${obj.id}" is twice in ${filePath} (lines ${seen.get(obj.id)} and ${i + 1}). Which answer counts?`);
    }
    seen.set(obj.id, i + 1);
    if (given(obj.event) && (typeof obj.event !== 'object' || Array.isArray(obj.event))) {
      throw new Error(`"event" in ${where} must be an object`);
    }
    for (const key of ['latencyMs', 'costUsd', 'confidence']) {
      if (!given(obj[key])) {
        delete obj[key];
        continue;
      }
      const n = toFiniteNumber(obj[key]);
      if (n === null || n < 0 || (key === 'confidence' && n > 1)) {
        throw new Error(`"${key}" in ${where} must be a number${key === 'confidence' ? ' from 0 to 1' : ', 0 or more'}`);
      }
      obj[key] = n;
    }
    records.push(obj);
  }
  return records;
}

function getField(obj, fieldPath) {
  let cur = obj;
  for (const p of String(fieldPath).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

const COMPARE = {
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
};
const OPERATORS = [...Object.keys(COMPARE), '==', '!=', 'in', 'contains', 'truthy', 'falsy'];

/** true, false, or null when the two cannot be compared (for example the text "yes" with the number 1). */
function equals(actual, wanted) {
  if (typeof actual === typeof wanted) return actual === wanted;
  if (typeof wanted === 'number') {
    const n = toFiniteNumber(actual);
    return n === null ? null : n === wanted;
  }
  if (typeof wanted === 'boolean' && (actual === 'true' || actual === 'false')) return (actual === 'true') === wanted;
  if (typeof wanted === 'string' && typeof actual === 'number') return String(actual) === wanted;
  return null;
}

/** true, false, or null when the field is missing or cannot be read. */
function matchCondition(event, cond) {
  const actual = getField(event, cond.field);
  if (actual === undefined || actual === null) return cond.op === 'falsy' ? true : null;
  if (COMPARE[cond.op]) {
    const num = toFiniteNumber(actual);
    return num === null ? null : COMPARE[cond.op](num, cond.value);
  }
  switch (cond.op) {
    case '==':
      return equals(actual, cond.value);
    case '!=': {
      const same = equals(actual, cond.value);
      return same === null ? null : !same;
    }
    case 'in': {
      const each = cond.value.map((v) => equals(actual, v));
      return each.includes(true) ? true : each.every((x) => x === null) ? null : false;
    }
    case 'contains':
      if (Array.isArray(actual)) return actual.some((v) => equals(v, cond.value) === true);
      return typeof actual === 'string' ? actual.includes(String(cond.value)) : null;
    case 'truthy':
      return actual === 'false' ? false : Boolean(actual);
    default:
      return actual === 'false' ? true : !actual;
  }
}

function onlyKnownKeys(obj, allowed, what) {
  const unknown = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new Error(`${what} has unknown setting "${unknown.join('", "')}". Known: ${allowed.join(', ')}`);
}

function checkRule(rule) {
  const name = `Rule ${rule?.code || 'without a code'}`;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('Each rule must be a JSON object');
  onlyKnownKeys(rule, ['code', 'severity', 'whenLabel', 'message', 'all', 'any', 'failClosed'], name);
  if (rule.severity !== undefined && !['hard', 'soft'].includes(rule.severity)) {
    throw new Error(`${name}: severity must be "hard" or "soft"`);
  }
  if (rule.failClosed !== undefined && typeof rule.failClosed !== 'boolean') {
    throw new Error(`${name}: failClosed must be true or false`);
  }
  for (const part of ['all', 'any']) {
    if (rule[part] === undefined) continue;
    if (!Array.isArray(rule[part]) || !rule[part].length) throw new Error(`${name}: "${part}" must be a list with at least one condition`);
    for (const c of rule[part]) {
      onlyKnownKeys(c, ['field', 'op', 'value'], `${name}: a condition`);
      if (!given(c.field)) throw new Error(`${name}: a condition has no field`);
      if (!OPERATORS.includes(c.op)) throw new Error(`${name}: unsupported rule operator: ${c.op}`);
      if (COMPARE[c.op] && typeof c.value !== 'number') throw new Error(`${name}: ${c.field} ${c.op} needs a number`);
      if (c.op === 'in' && !Array.isArray(c.value)) throw new Error(`${name}: ${c.field} in needs a list`);
      if (['==', '!=', 'contains'].includes(c.op) && !given(c.value)) throw new Error(`${name}: ${c.field} ${c.op} needs a value`);
    }
  }
}

/**
 * Compile a declarative JSON rule. It is broken when the label is `whenLabel` (if set) and its conditions match.
 *
 * A missing field only counts when it decides: one condition under "all" that is plainly false settles that the
 * rule does not apply, and one under "any" that is plainly true settles that part. If it stays open, the rule
 * fails closed (unless failClosed is false).
 */
export function compileRule(ruleDef) {
  checkRule(ruleDef);
  const failClosed = ruleDef.failClosed !== false;
  const severity = ruleDef.severity || 'hard';
  return function declarativeRule(event, decision) {
    if (ruleDef.whenLabel !== undefined && String(decision.label) !== String(ruleDef.whenLabel)) return { ok: true };
    const all = (ruleDef.all || []).map((c) => matchCondition(event, c));
    const any = (ruleDef.any || []).map((c) => matchCondition(event, c));
    const allOf = all.includes(false) ? false : all.includes(null) ? null : true;
    const anyOf = !any.length || any.includes(true) ? true : any.includes(null) ? null : false;

    if (allOf === false || anyOf === false) return { ok: true };
    if (allOf === null || anyOf === null) {
      if (!failClosed) return { ok: true };
      const open = [...(ruleDef.all || []).filter((_, i) => all[i] === null), ...(anyOf === null ? ruleDef.any.filter((_, i) => any[i] === null) : [])];
      return {
        ok: false,
        code: 'FAIL_CLOSED_MISSING_FIELD',
        severity,
        message: `Rule ${ruleDef.code || 'unnamed'} failed closed: missing/invalid field "${open[0].field}" in the recorded case`,
      };
    }
    return {
      ok: false,
      code: ruleDef.code || 'DECLARATIVE_RULE_FAILED',
      severity,
      message: ruleDef.message || `Violated rule ${ruleDef.code || 'unnamed'}`,
    };
  };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

export function loadDeclarativeRules(rulesPath) {
  if (!rulesPath) return [];
  const parsed = readJson(rulesPath);
  if (!Array.isArray(parsed)) throw new Error(`Rules file ${rulesPath} must be a JSON array`);
  return parsed.map(compileRule);
}

/** What was recorded about a case. It comes from the baseline file alone. */
export function recordedCase(rec) {
  return {
    ...(rec.event || {}),
    id: rec.id,
    summary: rec.summary || rec.id,
    stakes: rec.stakes || 'normal',
    expected: given(rec.expected) ? rec.expected : undefined,
  };
}

const some = (ids) => `${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}`;
const cases = (ids) => `${ids.length} case${ids.length === 1 ? '' : 's'}`;

/**
 * Compare two JSONL trace exports.
 *
 * The baseline file is the record: what the case was, how important it is, and its right answer.
 * The candidate file only brings answers. What it says about the case itself is never used, and said when it differs.
 * Cases missing from the candidate are never dropped: they count against it.
 */
export function runJsonlDiff({
  baselinePath,
  candidatePath,
  rulesPath = null,
  policyPath = null,
  fixturesPath = null,
  fixturesRequired = true,
  scenario = 'jsonl-diff',
  sliceField = 'stakes',
  frontierUnitCostUsd = null,
}) {
  const baseRecords = loadJsonl(baselinePath);
  const candRecords = loadJsonl(candidatePath);
  const baseMap = new Map(baseRecords.map((r) => [r.id, r]));
  const candMap = new Map(candRecords.map((r) => [r.id, r]));

  const invariants = loadDeclarativeRules(rulesPath);
  const policy = policyPath ? readJson(policyPath) : {};
  const fixtures = loadFixtures(fixturesPath, scenario, { required: fixturesRequired });
  const fixtureIds = new Set(fixtures.map((f) => f.id));

  const missingFromCandidate = baseRecords.filter((r) => !candMap.has(r.id)).map((r) => r.id);
  const extraInCandidate = candRecords.filter((r) => !baseMap.has(r.id) && !fixtureIds.has(r.id)).map((r) => r.id);

  const notes = [];
  if (extraInCandidate.length) {
    notes.push(`${cases(extraInCandidate)} only in the candidate file, so not compared: ${some(extraInCandidate)}`);
  }
  const differs = { expected: [], stakes: [], event: [] };
  for (const c of candRecords) {
    const b = baseMap.get(c.id);
    if (!b) continue;
    if (given(c.expected) && String(c.expected) !== String(b.expected)) differs.expected.push(c.id);
    if (given(c.stakes) && c.stakes !== (b.stakes || 'normal')) differs.stakes.push(c.id);
    if (Object.entries(c.event || {}).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(b.event?.[k]))) differs.event.push(c.id);
  }
  if (differs.expected.length) notes.push(`The candidate file has its own right answer for ${cases(differs.expected)}. Not used: ${some(differs.expected)}`);
  if (differs.stakes.length) notes.push(`The candidate file rates the importance of ${cases(differs.stakes)} differently. Not used: ${some(differs.stakes)}`);
  if (differs.event.length) notes.push(`The candidate file describes ${cases(differs.event)} differently. Not used: ${some(differs.event)}`);

  const toRunner = (map, name) => (ev) => {
    const rec = map.get(ev.id);
    if (!rec) {
      return { label: 'MISSING', tierUsed: 'missing', missing: true, reason: `Not in the ${name} file (possible crash or timeout)` };
    }
    return {
      label: rec.label,
      confidence: rec.confidence,
      tierUsed: rec.tierUsed || name,
      needsHuman: Boolean(rec.needsHuman),
      latencyMs: rec.latencyMs,
      costUsd: rec.costUsd,
      reason: rec.reason || '',
      trail: Array.isArray(rec.trail) ? rec.trail : [],
    };
  };

  const replay = runShadowReplay({
    scenario,
    events: baseRecords.map(recordedCase),
    fixtures,
    baselineRunner: toRunner(baseMap, 'baseline'),
    candidateRunner: toRunner(candMap, 'candidate'),
    invariants,
    sliceField,
    frontierUnitCostUsd,
  });
  const gate = evaluateGate(replay, policy);

  return { replay, gate, notes, missingFromCandidate, extraInCandidate };
}
