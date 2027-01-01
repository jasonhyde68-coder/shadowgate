/**
 * Release Gate Evaluator: turns shadow-replay evidence into an explicit SHIP / HOLD / ESCALATE verdict.
 */
export const DEFAULT_POLICY = {
  maxRegressions: 0,
  maxFixtureRegressions: 0,
  maxInvariantViolations: 0,
  maxP95LatencyMs: 250,
  maxCostPer1kUsd: 5.0,
  minAccuracyDelta: 0,
  maxHumanEscalationRate: 0.35,
};

export function evaluateGate(replay, policyOverrides = {}) {
  const policy = { ...DEFAULT_POLICY, ...policyOverrides };
  const checks = [];

  const totalRegressions = replay.counts.regressed + replay.counts.fixture_regressed;
  const escalationRate = replay.candidate.humanEscalations / (replay.totalEvents || 1);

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

  checks.push({
    id: 'accuracy_delta',
    label: 'Accuracy lift vs baseline',
    actual: `${replay.accuracyDelta >= 0 ? '+' : ''}${(replay.accuracyDelta * 100).toFixed(1)}%`,
    limit: `>= ${(policy.minAccuracyDelta * 100).toFixed(1)}%`,
    ok: replay.accuracyDelta >= policy.minAccuracyDelta,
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
    id: 'cost_budget',
    label: 'Candidate cost per 1k events',
    actual: `$${replay.candidate.costPer1kUsd.toFixed(2)}`,
    limit: `<= $${policy.maxCostPer1kUsd.toFixed(2)}`,
    ok: replay.candidate.costPer1kUsd <= policy.maxCostPer1kUsd,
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
