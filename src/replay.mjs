import { runInvariants } from './invariants.mjs';
import { mcnemarTest, wilsonInterval, calibrationStats } from './stats.mjs';

const known = (v) => v !== undefined && v !== null && v !== '';
/** Labels are names, so true and "true" are the same answer. */
const sameLabel = (a, b) => String(a) === String(b);
const isHard = (v) => (v.severity || 'hard') !== 'soft';

/** A recorded amount, or null when nothing usable was recorded. Never 0 for "we do not know". */
function amount(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeRuns(runs) {
  const n = runs.length || 1;
  const present = runs.filter((r) => !r.missing);
  const latencies = present.map((r) => r.latencyMs).filter((v) => v !== null).sort((a, b) => a - b);
  const costs = present.map((r) => r.costUsd).filter((v) => v !== null);
  const totalCost = costs.reduce((acc, c) => acc + c, 0);
  // Right or wrong is only known for cases with a right answer that both versions could have answered
  const judged = runs.filter((r) => r.comparable);
  const correct = judged.filter((r) => r.correct).length;
  const tierCounts = {};
  for (const r of runs) {
    const t = r.tierUsed || 'single';
    tierCounts[t] = (tierCounts[t] || 0) + 1;
  }

  return {
    total: runs.length,
    judged: judged.length,
    correct,
    accuracy: judged.length ? correct / judged.length : null,
    wilson95: wilsonInterval(correct, judged.length),
    invariantViolations: runs.filter((r) => r.violations.some(isHard)).length,
    softViolations: runs.filter((r) => r.violations.length && !r.violations.some(isHard)).length,
    humanEscalations: runs.filter((r) => r.needsHuman).length,
    missingCount: runs.length - present.length,
    coverageRate: present.length / n,
    latencyMissing: present.length - latencies.length,
    costMissing: present.length - costs.length,
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    p99LatencyMs: percentile(latencies, 99),
    totalCostUsd: costs.length ? Number(totalCost.toFixed(6)) : null,
    maxUnitCostUsd: costs.length ? costs.reduce((a, b) => Math.max(a, b), 0) : null,
    costPer1kUsd: costs.length ? Number(((totalCost / costs.length) * 1000).toFixed(4)) : null,
    calibration: calibrationStats(runs),
    tierCounts,
  };
}

function computeSlices(rows, sliceField = 'stakes') {
  const buckets = new Map();
  for (const r of rows) {
    if (!r.comparable) continue;
    const key = String(r.event?.[sliceField] ?? r[sliceField] ?? 'default');
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(r);
  }
  const slices = {};
  for (const [key, list] of buckets.entries()) {
    const baselineAccuracy = list.filter((x) => x.baseline.correct).length / list.length;
    const candidateAccuracy = list.filter((x) => x.candidate.correct).length / list.length;
    slices[key] = {
      count: list.length,
      baselineAccuracy,
      candidateAccuracy,
      accuracyDelta: candidateAccuracy - baselineAccuracy,
      regressions: list.filter((x) => x.baseline.correct && !x.candidate.correct).length,
    };
  }
  return slices;
}

/** One answer, with what the rules say about it. A version cannot report itself free of violations. */
function readAnswer(out, event, expected, invariants, fallbackTier) {
  const missing = Boolean(out.missing);
  const violations = missing ? [] : runInvariants(event, out, invariants);
  for (const v of missing ? [] : out.violations || []) {
    if (!violations.some((x) => x.code === v.code)) violations.push(v);
  }
  const broken = violations.some(isHard);
  return {
    label: out.label,
    confidence: amount(out.confidence),
    tierUsed: out.tierUsed || fallbackTier,
    needsHuman: Boolean(out.needsHuman),
    missing,
    escalationReason: out.escalationReason || null,
    latencyMs: amount(out.latencyMs),
    costUsd: amount(out.costUsd),
    reason: out.reason || '',
    violations,
    trail: out.trail || [],
    correct: known(expected) ? !missing && !broken && sameLabel(out.label, expected) : null,
  };
}

function statusOf({ base, cand, locked, labelled }) {
  const broken = cand.violations.some(isHard);
  if (cand.missing) return 'missing_candidate';
  if (locked && !cand.correct) return 'fixture_regressed';
  if (broken) return 'invariant_violated';
  if (!labelled) return !base.missing && sameLabel(base.label, cand.label) ? 'unlabelled_same' : 'unlabelled_changed';
  if (base.missing) return cand.correct ? 'locked_pass' : 'fixture_regressed';
  if (base.correct && !cand.correct) return 'regressed';
  if (!base.correct && cand.correct) return 'improved';
  if (!base.correct && !cand.correct) return 'agreed_fail';
  return cand.needsHuman ? 'escalated_human' : 'agreed_pass';
}

const STATUSES = [
  'agreed_pass', 'improved', 'regressed', 'fixture_regressed', 'invariant_violated', 'missing_candidate',
  'escalated_human', 'agreed_fail', 'locked_pass', 'unlabelled_same', 'unlabelled_changed',
];

/**
 * Shadow replay: both versions answer the same recorded cases and every locked human correction.
 *
 * A case without a right answer is never counted as right. It only shows whether the answer changed.
 */
export function runShadowReplay({
  scenario = 'custom',
  events = [],
  fixtures = [],
  baselineRunner,
  candidateRunner,
  invariants = [],
  frontierUnitCostUsd = 0.008,
  sliceField = 'stakes',
}) {
  const fixtureMap = new Map(fixtures.map((f) => [f.id, f]));
  const eventIds = new Set(events.map((e) => e.id));
  const allEvents = [...events];
  for (const fx of fixtures) {
    if (!eventIds.has(fx.id)) allEvents.push({ ...fx.event, id: fx.id, expected: fx.expectedDecision, _fromFixture: true });
  }

  const rows = allEvents.map((event) => {
    const locked = fixtureMap.get(event.id) || null;
    const expected = locked ? locked.expectedDecision : event.expected;
    const labelled = known(expected);
    const base = readAnswer(baselineRunner(event), event, expected, invariants, 'baseline');
    const cand = readAnswer(candidateRunner(event), event, expected, invariants, 'candidate');
    return {
      id: event.id,
      summary: event.summary || event.id,
      stakes: event.stakes || 'normal',
      expected,
      isLockedFixture: Boolean(locked),
      fixtureRationale: locked?.rationale || null,
      event,
      baseline: base,
      candidate: cand,
      comparable: labelled && !base.missing,
      agreed: !base.missing && !cand.missing && sameLabel(base.label, cand.label),
      status: statusOf({ base, cand, locked, labelled }),
    };
  });

  const baseline = summarizeRuns(rows.map((r) => ({ ...r.baseline, comparable: r.comparable })));
  const candidate = summarizeRuns(rows.map((r) => ({ ...r.candidate, comparable: r.comparable })));
  const paired = rows.filter((r) => r.comparable);
  const pairedRegressions = paired.filter((r) => r.baseline.correct && !r.candidate.correct).length;
  const pairedImprovements = paired.filter((r) => !r.baseline.correct && r.candidate.correct).length;

  // Only when every cost is known, and only against a price somebody named
  const canCompareCost = frontierUnitCostUsd > 0 && rows.length > 0 && !candidate.costMissing && !candidate.missingCount;
  const allFrontier = rows.length * frontierUnitCostUsd;

  return {
    scenario,
    generatedAt: new Date().toISOString(),
    totalEvents: rows.length,
    lockedFixturesCount: fixtures.length,
    agreementRate: rows.filter((r) => r.agreed).length / (rows.length || 1),
    accuracyDelta: paired.length ? candidate.accuracy - baseline.accuracy : null,
    frontierUnitCostUsd: canCompareCost ? frontierUnitCostUsd : null,
    costSavingsVsFrontierPct: canCompareCost ? Number((((allFrontier - candidate.totalCostUsd) / allFrontier) * 100).toFixed(1)) : null,
    stats: { pairedRegressions, pairedImprovements, mcnemar: mcnemarTest(pairedRegressions, pairedImprovements) },
    slices: computeSlices(rows, sliceField),
    counts: {
      ...Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])),
      // Right before and wrong now, also when a broken rule is why. Cases without an answer count under missing.
      got_worse: rows.filter((r) => r.status === 'fixture_regressed' || (r.comparable && !r.candidate.missing && r.baseline.correct && !r.candidate.correct)).length,
    },
    baseline,
    candidate,
    rows,
  };
}
