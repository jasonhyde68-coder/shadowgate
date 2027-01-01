/**
 * Release Gate Evaluator (v1.0): turns shadow-replay evidence into an explicit SHIP / HOLD / ESCALATE verdict.
 * Enforces coverage, slice-level regressions (Simpson's paradox), paired significance, calibration,
 * tail latency (p99), and max unit cost in addition to regressions & domain invariants.
 */
export const DEFAULT_POLICY = {
  maxRegressions: 0,
  maxFixtureRegressions: 0,
  maxInvariantViolations: 0,
  minCoverageRate: 1.0,
  maxSliceAccuracyDrop: 0.05,
  maxP95LatencyMs: 250,
  maxP99LatencyMs: 1000,
  maxCostPer1kUsd: 5.0,
  maxUnitCostUsd: 0.05,
  maxOverconfidentErrorRate: 0.1,
  minAccuracyDelta: 0,
  requireStatSig: false,
  maxHumanEscalationRate: 0.35,
};

export function evaluateGate(replay, policyOverrides = {}) {
  const policy = { ...DEFAULT_POLICY, ...policyOverrides };
  const checks = [];

  const totalRegressions = replay.counts.regressed + replay.counts.fixture_regressed;
  const escalationRate = replay.candidate.humanEscalations / (replay.totalEvents || 1);

  checks.push({
    id: 'coverage_rate',
    label: 'Candidate trace coverage',
    actual: `${(replay.candidate.coverageRate * 100).toFixed(1)}%`,
    limit: `>= ${(policy.minCoverageRate * 100).toFixed(1)}%`,
    ok: replay.candidate.coverageRate >= policy.minCoverageRate,
    blocker: true,
  });

  checks.push({
    id: 'fixture_regressions',
    label: 'Locked human-override fixtures',
    actual: replay.counts.fixture_regressed,
    limit: `<= ${policy.maxFixtureRegressions}`,
    ok: replay.counts.fixture_regressed <= policy.maxFixtureRegressions,
    blocker: true,
  });

  checks.push({
    id: 'invariant_violations',
    label: 'Hard domain invariant violations',
    actual: replay.candidate.invariantViolations,
    limit: `<= ${policy.maxInvariantViolations}`,
    ok: replay.candidate.invariantViolations <= policy.maxInvariantViolations,
    blocker: true,
  });

  checks.push({
    id: 'baseline_regressions',
    label: 'Regressions vs live baseline',
    actual: totalRegressions,
    limit: `<= ${policy.maxRegressions}`,
    ok: totalRegressions <= policy.maxRegressions,
    blocker: true,
  });

  // Simpson's paradox / slice regression guard
  let worstSliceDrop = 0;
  let worstSliceName = 'none';
  for (const [name, s] of Object.entries(replay.slices || {})) {
    if (s.accuracyDelta < -worstSliceDrop) {
      worstSliceDrop = Number((-s.accuracyDelta).toFixed(4));
      worstSliceName = name;
    }
  }
  checks.push({
    id: 'slice_regression',
    label: 'Worst cohort slice drop',
    actual: worstSliceDrop > 0 ? `-${(worstSliceDrop * 100).toFixed(1)}% (${worstSliceName})` : '0.0%',
    limit: `<= ${(policy.maxSliceAccuracyDrop * 100).toFixed(1)}%`,
    ok: worstSliceDrop <= policy.maxSliceAccuracyDrop,
    blocker: true,
  });

  checks.push({
    id: 'accuracy_delta',
    label: 'Accuracy lift vs baseline',
    actual: `${replay.accuracyDelta >= 0 ? '+' : ''}${(replay.accuracyDelta * 100).toFixed(1)}%`,
    limit: `>= ${(policy.minAccuracyDelta * 100).toFixed(1)}%`,
    ok: replay.accuracyDelta >= policy.minAccuracyDelta,
    blocker: true,
  });

  if (policy.requireStatSig) {
    const p = replay.stats?.mcnemar?.pValue ?? 1;
    const netPositive = (replay.stats?.pairedImprovements ?? 0) > (replay.stats?.pairedRegressions ?? 0);
    checks.push({
      id: 'mcnemar_significance',
      label: 'Paired statistical significance (McNemar)',
      actual: `p=${p}`,
      limit: 'p < 0.05 (net positive)',
      ok: netPositive && p < 0.05,
      blocker: true,
    });
  }

  checks.push({
    id: 'overconfident_errors',
    label: 'Overconfident error rate (conf >= 0.85)',
    actual: `${(replay.candidate.calibration.overconfidentErrorRate * 100).toFixed(1)}%`,
    limit: `<= ${(policy.maxOverconfidentErrorRate * 100).toFixed(1)}%`,
    ok: replay.candidate.calibration.overconfidentErrorRate <= policy.maxOverconfidentErrorRate,
    blocker: true,
  });

  checks.push({
    id: 'p95_latency',
    label: 'Candidate p95 latency',
    actual: `${replay.candidate.p95LatencyMs} ms`,
    limit: `<= ${policy.maxP95LatencyMs} ms`,
    ok: replay.candidate.p95LatencyMs <= policy.maxP95LatencyMs,
    blocker: true,
  });

  checks.push({
    id: 'p99_latency',
    label: 'Candidate p99 tail latency',
    actual: `${replay.candidate.p99LatencyMs} ms`,
    limit: `<= ${policy.maxP99LatencyMs} ms`,
    ok: replay.candidate.p99LatencyMs <= policy.maxP99LatencyMs,
    blocker: true,
  });

  checks.push({
    id: 'cost_budget',
    label: 'Candidate cost per 1k events',
    actual: `$${replay.candidate.costPer1kUsd.toFixed(2)}`,
    limit: `<= $${policy.maxCostPer1kUsd.toFixed(2)}`,
    ok: replay.candidate.costPer1kUsd <= policy.maxCostPer1kUsd,
    blocker: true,
  });

  checks.push({
    id: 'max_unit_cost',
    label: 'Max single-event cost',
    actual: `$${replay.candidate.maxUnitCostUsd.toFixed(4)}`,
    limit: `<= $${policy.maxUnitCostUsd.toFixed(4)}`,
    ok: replay.candidate.maxUnitCostUsd <= policy.maxUnitCostUsd,
    blocker: true,
  });

  checks.push({
    id: 'human_escalation_rate',
    label: 'Human review queue load',
    actual: `${(escalationRate * 100).toFixed(1)}%`,
    limit: `<= ${(policy.maxHumanEscalationRate * 100).toFixed(0)}%`,
    ok: escalationRate <= policy.maxHumanEscalationRate,
    blocker: false,
  });

  const failedBlockers = checks.filter((c) => !c.ok && c.blocker);
  const failedWarnings = checks.filter((c) => !c.ok && !c.blocker);

  let verdict = 'SHIP';
  if (failedBlockers.length > 0) {
    verdict = 'HOLD';
  } else if (failedWarnings.length > 0) {
    verdict = 'ESCALATE';
  }

  return {
    verdict,
    exitCode: verdict === 'SHIP' ? 0 : 1,
    policy,
    checks,
    reasons: [...failedBlockers, ...failedWarnings].map(
      (c) => `${c.label}: got ${c.actual} (limit ${c.limit})`
    ),
  };
}
