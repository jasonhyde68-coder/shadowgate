import { runInvariants } from './invariants.mjs';
import { mcnemarTest, wilsonInterval, calibrationStats } from './stats.mjs';

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeRuns(runs) {
  const n = runs.length || 1;
  const latencies = runs.map((r) => (Number.isFinite(r.latencyMs) ? r.latencyMs : 0)).sort((a, b) => a - b);
  const costs = runs.map((r) => (Number.isFinite(r.costUsd) ? r.costUsd : 0));
  const totalCost = costs.reduce((acc, c) => acc + c, 0);
  const maxUnitCostUsd = costs.length ? Math.max(...costs) : 0;
  const correct = runs.filter((r) => r.correct).length;
  const invariantViolations = runs.filter((r) => (r.violations?.length ?? 0) > 0).length;
  const humanEscalations = runs.filter((r) => r.needsHuman).length;
  const missingCount = runs.filter((r) => r.missing).length;

  const tierCounts = {};
  for (const r of runs) {
    const t = r.tierUsed || 'single';
    tierCounts[t] = (tierCounts[t] || 0) + 1;
  }

  return {
    total: runs.length,
    correct,
    accuracy: Number((correct / n).toFixed(4)),
    wilson95: wilsonInterval(correct, runs.length),
    invariantViolations,
    humanEscalations,
    missingCount,
    coverageRate: Number(((runs.length - missingCount) / n).toFixed(4)),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    p99LatencyMs: percentile(latencies, 99),
    totalCostUsd: Number(totalCost.toFixed(6)),
    maxUnitCostUsd: Number(maxUnitCostUsd.toFixed(6)),
    costPer1kUsd: Number(((totalCost / n) * 1000).toFixed(4)),
    calibration: calibrationStats(runs),
    tierCounts,
  };
}

function computeSlices(rows, sliceField = 'stakes') {
  const buckets = new Map();
  for (const r of rows) {
    const key = String(r.event?.[sliceField] ?? r[sliceField] ?? 'default');
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(r);
  }
  const slices = {};
  for (const [key, list] of buckets.entries()) {
    const n = list.length || 1;
    const baseAcc = list.filter((x) => x.baseline.correct).length / n;
    const candAcc = list.filter((x) => x.candidate.correct).length / n;
    const regressions = list.filter((x) => x.baseline.correct && !x.candidate.correct).length;
    slices[key] = {
      count: list.length,
      baselineAccuracy: Number(baseAcc.toFixed(4)),
      candidateAccuracy: Number(candAcc.toFixed(4)),
      accuracyDelta: Number((candAcc - baseAcc).toFixed(4)),
      regressions,
    };
  }
  return slices;
}

/**
 * Shadow-Replay & Counterfactual Diff Engine (v1.0).
 * Computes paired stats (McNemar + Wilson CI), per-slice regressions (Simpson's paradox defense),
 * calibration / overconfident error rates, p99 tail latency, max unit cost, and missing-trace coverage.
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
  const allEvents = [...events];
  for (const fx of fixtures) {
    if (!allEvents.some((e) => e.id === fx.id)) {
      allEvents.push({ ...fx.event, id: fx.id, expected: fx.expectedDecision, _fromFixture: true });
    }
  }

  const rows = [];
  const baseRuns = [];
  const candRuns = [];
  let pairedRegressions = 0;
  let pairedImprovements = 0;

  for (const rawEvent of allEvents) {
    const lockedFixture = fixtureMap.get(rawEvent.id) || null;
    const expected = lockedFixture ? lockedFixture.expectedDecision : rawEvent.expected;

    const baseOut = baselineRunner(rawEvent);
    const candOut = candidateRunner(rawEvent);

    const baseViolations =
      baseOut.violations !== undefined ? baseOut.violations : runInvariants(rawEvent, baseOut, invariants);
    const candViolations =
      candOut.violations !== undefined ? candOut.violations : runInvariants(rawEvent, candOut, invariants);

    const baseCorrect = !baseOut.missing && (expected ? baseOut.label === expected && baseViolations.length === 0 : baseViolations.length === 0);
    const candCorrect = !candOut.missing && (expected ? candOut.label === expected && candViolations.length === 0 : candViolations.length === 0);

    if (baseCorrect && !candCorrect) pairedRegressions++;
    if (!baseCorrect && candCorrect) pairedImprovements++;

    const agreed = !candOut.missing && baseOut.label === candOut.label;

    let status = 'agreed_pass';
    if (candOut.missing) {
      status = 'missing_candidate';
    } else if (lockedFixture && !candCorrect) {
      status = 'fixture_regressed';
    } else if (candViolations.length > 0) {
      status = 'invariant_violated';
    } else if (baseCorrect && !candCorrect) {
      status = 'regressed';
    } else if (!baseCorrect && candCorrect) {
      status = 'improved';
    } else if (!baseCorrect && !candCorrect) {
      status = 'agreed_fail';
    } else if (candOut.needsHuman) {
      status = 'escalated_human';
    }

    baseRuns.push({ ...baseOut, violations: baseViolations, correct: baseCorrect });
    candRuns.push({ ...candOut, violations: candViolations, correct: candCorrect });

    rows.push({
      id: rawEvent.id,
      summary: rawEvent.summary || rawEvent.id,
      stakes: rawEvent.stakes || 'normal',
      expected,
      isLockedFixture: Boolean(lockedFixture),
      fixtureRationale: lockedFixture?.rationale || null,
      event: rawEvent,
      baseline: {
        label: baseOut.label,
        confidence: baseOut.confidence ?? 0,
        tierUsed: baseOut.tierUsed || 'baseline',
        needsHuman: Boolean(baseOut.needsHuman),
        missing: Boolean(baseOut.missing),
        latencyMs: baseOut.latencyMs ?? 0,
        costUsd: baseOut.costUsd ?? 0,
        reason: baseOut.reason || '',
        violations: baseViolations,
        correct: baseCorrect,
      },
      candidate: {
        label: candOut.label,
        confidence: candOut.confidence ?? 0,
        tierUsed: candOut.tierUsed || 'candidate',
        needsHuman: Boolean(candOut.needsHuman),
        missing: Boolean(candOut.missing),
        escalationReason: candOut.escalationReason || null,
        latencyMs: candOut.latencyMs ?? 0,
        costUsd: candOut.costUsd ?? 0,
        reason: candOut.reason || '',
        violations: candViolations,
        correct: candCorrect,
        trail: candOut.trail || [],
      },
      agreed,
      status,
    });
  }

  const baselineSummary = summarizeRuns(baseRuns);
  const candidateSummary = summarizeRuns(candRuns);

  const naiveFrontierCost = allEvents.length * frontierUnitCostUsd;
  const costSavingsPct =
    naiveFrontierCost > 0
      ? Number((((naiveFrontierCost - candidateSummary.totalCostUsd) / naiveFrontierCost) * 100).toFixed(1))
      : 0;

  const agreedCount = rows.filter((r) => r.agreed).length;
  const counts = {
    agreed_pass: rows.filter((r) => r.status === 'agreed_pass').length,
    improved: rows.filter((r) => r.status === 'improved').length,
    regressed: rows.filter((r) => r.status === 'regressed').length,
    fixture_regressed: rows.filter((r) => r.status === 'fixture_regressed').length,
    invariant_violated: rows.filter((r) => r.status === 'invariant_violated').length,
    missing_candidate: rows.filter((r) => r.status === 'missing_candidate').length,
    escalated_human: rows.filter((r) => r.status === 'escalated_human').length,
    agreed_fail: rows.filter((r) => r.status === 'agreed_fail').length,
  };

  return {
    scenario,
    generatedAt: new Date().toISOString(),
    totalEvents: rows.length,
    lockedFixturesCount: fixtures.length,
    agreementRate: Number((agreedCount / (rows.length || 1)).toFixed(4)),
    accuracyDelta: Number((candidateSummary.accuracy - baselineSummary.accuracy).toFixed(4)),
    costSavingsVsFrontierPct: costSavingsPct,
    stats: {
      pairedRegressions,
      pairedImprovements,
      mcnemar: mcnemarTest(pairedRegressions, pairedImprovements),
    },
    slices: computeSlices(rows, sliceField),
    counts,
    baseline: baselineSummary,
    candidate: candidateSummary,
    rows,
  };
}
