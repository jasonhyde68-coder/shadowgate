import { runInvariants } from './invariants.mjs';
import { mcnemarTest, wilsonInterval, calibrationStats } from './stats.mjs';
import { LEVEL, chanceOfDrop, chanceOfGain, clearCases, blindSpots } from './repeats.mjs';
import { changeInterval } from './interval.mjs';
import { chanceOfClumping } from './batches.mjs';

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

/** runs: one entry per answer. cases: one per case, with the share of its answers that were right. */
function summarizeRuns(runs, cases, repeated) {
  const present = runs.filter((r) => !r.missing);
  const latencies = present.map((r) => r.latencyMs).filter((v) => v !== null).sort((a, b) => a - b);
  const costs = present.map((r) => r.costUsd).filter((v) => v !== null);
  const totalCost = costs.reduce((acc, c) => acc + c, 0);
  // Right or wrong is only known for cases with a right answer that both versions could have answered
  const judged = cases.filter((c) => c.comparable);
  const correct = judged.reduce((a, c) => a + c.right / c.of, 0);
  const tierCounts = {};
  for (const r of runs) {
    const t = r.tierUsed || 'single';
    tierCounts[t] = (tierCounts[t] || 0) + 1;
  }

  return {
    total: cases.length,
    answers: present.length,
    judged: judged.length,
    correct,
    accuracy: judged.length ? correct / judged.length : null,
    wilson95: repeated ? null : wilsonInterval(correct, judged.length), // answers to the same case are not separate cases
    invariantViolations: runs.filter((r) => r.violations.some(isHard)).length,
    softViolations: runs.filter((r) => r.violations.length && !r.violations.some(isHard)).length,
    humanEscalations: runs.filter((r) => r.needsHuman).length,
    missingCount: cases.filter((c) => c.short).length,
    missingAnswers: runs.length - present.length,
    coverageRate: cases.filter((c) => !c.short).length / (cases.length || 1),
    latencyMissing: present.length - latencies.length,
    costMissing: present.length - costs.length,
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    p99LatencyMs: percentile(latencies, 99),
    totalCostUsd: costs.length ? Number(totalCost.toFixed(6)) : null,
    maxUnitCostUsd: costs.length ? costs.reduce((a, b) => Math.max(a, b), 0) : null,
    costPer1kUsd: costs.length ? Number(((totalCost / costs.length) * 1000).toFixed(4)) : null,
    confidenceMissing: present.filter((r) => r.correct !== null && r.confidence === null).length,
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
  const slices = Object.create(null);
  for (const [key, list] of buckets.entries()) {
    const mean = (side) => list.reduce((a, x) => a + x[side].right / x[side].of, 0) / list.length;
    const baselineAccuracy = mean('baseline');
    const candidateAccuracy = mean('candidate');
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

const mostCommon = (labels) => {
  const count = new Map();
  for (const l of labels) count.set(String(l), (count.get(String(l)) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]);
};

/** All answers of one version to one case. With one answer this is that answer. */
function readCase(given, wanted, event, expected, invariants, fallbackTier) {
  const list = (Array.isArray(given) ? given : [given]).filter((a) => a && !a.missing);
  const gap = (Array.isArray(given) ? null : given) || {};
  while (list.length < wanted) list.push({ ...gap, label: gap.label ?? 'MISSING', tierUsed: gap.tierUsed || 'missing', missing: true });
  const answers = list.map((a) => readAnswer(a, event, expected, invariants, fallbackTier));
  const there = answers.filter((a) => !a.missing);
  const counted = mostCommon(there.map((a) => a.label));
  const shown = there.find((a) => String(a.label) === counted[0][0]) || answers[0];
  if (answers.length === 1) return { ...shown, answers, right: shown.correct ? 1 : 0, of: 1, short: shown.missing, says: String(shown.label) };
  const known = answers[0].correct !== null;
  return {
    ...shown,
    answers,
    short: there.length < answers.length,
    missing: !there.length,
    right: answers.filter((a) => a.correct).length,
    of: answers.length,
    correct: known ? answers.every((a) => a.correct) : null,
    needsHuman: there.some((a) => a.needsHuman),
    violations: answers.flatMap((a) => a.violations).filter((v, i, all) => all.findIndex((x) => x.code === v.code) === i),
    says: [...counted.map(([l, k]) => `${l} ×${k}`), ...(there.length < answers.length ? [`MISSING ×${answers.length - there.length}`] : [])].join(', '),
  };
}

/**
 * Did an answer nobody has judged change? Today may already vary, so: an answer today never gave, or a clear shift
 * between the ones it did give. This only asks a person to look, so it may be quick to say yes.
 */
function shifted(base, cand) {
  const before = base.answers.filter((a) => !a.missing).map((a) => String(a.label));
  const now = cand.answers.filter((a) => !a.missing).map((a) => String(a.label));
  if (now.some((l) => !before.includes(l))) return true;
  return [...new Set(before)].some((l) => chanceOfDrop([{ n: before.length, b: before.filter((x) => x === l).length, m: now.length, c: now.filter((x) => x === l).length }]) <= 0.05);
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
    batch: known(out.batch) ? String(out.batch) : undefined,
    correct: known(expected) ? !missing && !broken && sameLabel(out.label, expected) : null,
  };
}

/** With several answers, a case is only better or worse when chance does not explain it. */
function repeatedStatus({ baseline: base, candidate: cand, isLockedFixture: locked, comparable }, clear) {
  if (locked && !cand.correct) return 'fixture_regressed';
  if (cand.short) return 'missing_candidate';
  if (cand.violations.some(isHard)) return 'invariant_violated';
  if (cand.correct === null) return base.missing || shifted(base, cand) ? 'unlabelled_changed' : 'unlabelled_same';
  if (!comparable) return 'locked_pass';
  if (clear) return clear === 'worse' ? 'regressed' : 'improved';
  if (base.right === base.of && cand.right === cand.of) return cand.needsHuman ? 'escalated_human' : 'agreed_pass';
  if (!base.right && !cand.right) return 'agreed_fail';
  return cand.right / cand.of < base.right / base.of ? 'maybe_worse' : 'varies';
}

function statusOf({ base, cand, locked, labelled }) {
  const broken = cand.violations.some(isHard);
  if (locked && !cand.correct) return 'fixture_regressed';
  if (cand.missing) return 'missing_candidate';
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
  'escalated_human', 'agreed_fail', 'locked_pass', 'unlabelled_same', 'unlabelled_changed', 'maybe_worse', 'varies',
];

/**
 * Shadow replay: both versions answer the same recorded cases and every locked human correction.
 *
 * A case without a right answer is never counted as right. It only shows whether the answer changed.
 *
 * A runner gives one answer, or a list of separate answers to the same case. As soon as one case has more than one,
 * a drop only counts when it is larger than the answers vary anyway (see repeats.mjs).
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

  const count = (a) => (Array.isArray(a) ? a : [a]).filter((x) => x && !x.missing).length;
  const given = allEvents.map((event) => ({ event, base: baselineRunner(event), cand: candidateRunner(event) }));
  const often = given.reduce((a, g) => Math.max(a, count(g.cand)), 1);
  const before = given.filter((g) => count(g.base)).map((g) => count(g.base));
  const even = before.every((k) => k === before[0]);
  const repeated = often > 1 || before.some((k) => k > 1);

  const rows = given.map(({ event, base: baseGiven, cand: candGiven }) => {
    const locked = fixtureMap.get(event.id) || null;
    const expected = locked ? locked.expectedDecision : event.expected;
    const labelled = known(expected);
    const base = readCase(baseGiven, 1, event, expected, invariants, 'baseline');
    // Every case gets as many answers as the others, unless today's recording is uneven too. Fewer means some were lost.
    const wanted = even ? often : Math.max(1, Math.min(often, count(baseGiven)));
    const cand = readCase(candGiven, wanted, event, expected, invariants, 'candidate');
    return {
      id: event.id,
      summary: event.summary || event.id,
      stakes: event.stakes ?? 'normal',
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

  const paired = rows.filter((r) => r.comparable);
  const slices = computeSlices(rows, sliceField);
  const pair = (r) => ({ n: r.baseline.of, b: r.baseline.right, m: r.candidate.of, c: r.candidate.right });
  const groups = Object.keys(slices);
  const inGroup = Object.fromEntries(groups.map((name) => [name, paired.filter((r) => String(r.event?.[sliceField] ?? r[sliceField] ?? 'default') === name)]));
  for (const name of groups) {
    slices[name].chance = Math.min(1, chanceOfDrop(inGroup[name].map(pair)) * groups.length); // several groups, several chances to be unlucky
    slices[name].interval = changeInterval(inGroup[name].map(pair));
  }
  const sure = (side) => side.answers.filter((a) => !a.missing && a.confidence !== null);
  const overconfident = paired.map((r) => [sure(r.baseline), sure(r.candidate)]).filter(([x, y]) => x.length && y.length)
    .map(([x, y]) => ({ n: x.length, b: x.filter((a) => a.correct || a.confidence < 0.85).length, m: y.length, c: y.filter((a) => a.correct || a.confidence < 0.85).length }));
  const luck = { level: LEVEL, drop: chanceOfDrop(paired.map(pair)), overconfident: overconfident.length ? chanceOfDrop(overconfident) : 1 };
  let chance = null;
  if (repeated) {
    const clear = clearCases(paired.map(pair));
    paired.forEach((r, i) => (r.clear = clear[i]));
    for (const r of rows) r.status = repeatedStatus(r, r.clear);
    for (const name of groups) slices[name].regressions = inGroup[name].filter((r) => r.clear === 'worse').length;
    const clumps = ['baseline', 'candidate'].map((side) => chanceOfClumping(paired.map((r) => r[side].answers.filter((a) => !a.missing).map((a) => ({ batch: a.batch, right: a.correct })))));
    const varies = (side) => rows.filter((r) => mostCommon(r[side].answers.filter((a) => !a.missing).map((a) => a.label)).length > 1).length;
    const size = (side) => { const k = rows.filter((r) => !r[side].missing).map((r) => r[side].answers.filter((a) => !a.missing).length); return [Math.min(...k), Math.max(...k)]; };
    chance = {
      ...luck,
      clumping: clumps.every((p) => p === null) ? null : Math.min(1, ...clumps.map((p) => (p === null ? 1 : p * 2))), // two versions, two chances to be unlucky
      answers: { baseline: size('baseline'), candidate: size('candidate') },
      varies: { baseline: varies('baseline'), candidate: varies('candidate') },
      gain: chanceOfGain(paired.map(pair)),
      blind: blindSpots(paired.map(pair)),
      lower: rows.filter((r) => r.status === 'maybe_worse').length,
    };
  }

  const summary = (side) => summarizeRuns(
    rows.flatMap((r) => r[side].answers.map((a) => ({ ...a, comparable: r.comparable }))),
    rows.map((r) => ({ comparable: r.comparable, right: r[side].right, of: r[side].of, short: r[side].short })),
    repeated
  );
  const baseline = summary('baseline');
  const candidate = summary('candidate');
  const pairedRegressions = paired.filter((r) => (repeated ? r.clear === 'worse' : r.baseline.correct && !r.candidate.correct)).length;
  const pairedImprovements = paired.filter((r) => (repeated ? r.clear === 'better' : !r.baseline.correct && r.candidate.correct)).length;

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
    stats: { pairedRegressions, pairedImprovements, mcnemar: repeated ? null : mcnemarTest(pairedRegressions, pairedImprovements) },
    repeated: chance,
    single: repeated ? null : luck, // one answer per case: for these pairs the chance of the drop is McNemar's exact test, one-sided
    interval: changeInterval(paired.map(pair)),
    slices,
    counts: {
      ...Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])),
      // Right before and wrong now, also when a broken rule is why. Cases without an answer count under missing,
      // and a broken correction counts under corrections: it may have been wrong before too.
      got_worse: rows.filter((r) => !r.candidate.missing && (repeated ? r.clear === 'worse' : r.comparable && r.baseline.correct && !r.candidate.correct)).length,
    },
    baseline,
    candidate,
    rows,
  };
}
