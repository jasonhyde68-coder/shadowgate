/**
 * Release gate: turns a shadow replay into SHIP, HOLD or ESCALATE.
 *   HOLD      a limit was broken
 *   ESCALATE  nothing was broken, but a person has to look first
 *   SHIP      every check that could be made has passed; the ones that could not be made are listed
 */
export const DEFAULT_POLICY = {
  maxRegressions: 0,
  maxFixtureRegressions: 0,
  maxInvariantViolations: 0,
  maxSoftViolations: 0,
  maxUnreviewedChanges: 0,
  minCoverageRate: 1.0,
  maxSliceAccuracyDrop: 0.05,
  maxP95LatencyMs: 250,
  maxP99LatencyMs: 1000,
  maxCostPer1kUsd: 5.0,
  maxUnitCostUsd: 0.05,
  maxOverconfidentErrorRate: 0.1,
  minAccuracyDelta: 0,
  requireStatSig: false,
  requireEnoughAnswers: true,
  maxHumanEscalationRate: 0.35,
};

const EPS = 1e-9; // so that 0.05 measured as 0.04999999 still counts as 0.05
const pct = (x) => `${(x * 100).toFixed(1)}%`;
/** Never rounds a shortfall away: one case missing of 30,000 is not "100.0%". */
const share = (have, all) => (have === all ? pct(all ? 1 : 0) : `${Math.min(99.9, (have / (all || 1)) * 100).toFixed(1)}% (${have} of ${all})`);

export function checkPolicy(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('The policy must be a JSON object');
  for (const [key, value] of Object.entries(policy)) {
    if (!Object.hasOwn(DEFAULT_POLICY, key)) {
      throw new Error(`The policy has unknown setting "${key}". Known: ${Object.keys(DEFAULT_POLICY).join(', ')}`);
    }
    const wanted = typeof DEFAULT_POLICY[key];
    if (typeof value !== wanted || (wanted === 'number' && !Number.isFinite(value))) {
      throw new Error(`Policy setting "${key}" must be ${wanted === 'number' ? 'a number' : 'true or false'}`);
    }
  }
  return policy;
}

const odds = (p) => (p < 0.0001 ? 'less than 1 in 10,000' : `about 1 in ${Math.round(1 / p).toLocaleString('en-US')}`);

/**
 * With several answers per case, a drop has to be larger than the answers vary anyway before it holds a version.
 * Rules and human corrections stay absolute: one wrong answer is enough.
 */
export function evaluateGate(replay, policyOverrides = {}) {
  checkPolicy(policyOverrides);
  const policy = { ...DEFAULT_POLICY, ...policyOverrides };
  const asked = (key) => Object.hasOwn(policyOverrides, key);
  const { baseline, candidate, counts } = replay;
  const many = replay.repeated || null; // null: one answer per case
  const unlikely = (p) => p <= many.level + EPS;
  const checks = [];
  const add = (id, label, actual, limit, ok, blocker = true) => checks.push({ id, label, actual, limit, ok, blocker, skipped: false });
  const skip = (id, label, actual, limit) => checks.push({ id, label, actual, limit, ok: true, blocker: false, skipped: true });

  add('coverage_rate', 'Cases the candidate answered', share(replay.totalEvents - candidate.missingCount, replay.totalEvents),
    `>= ${pct(policy.minCoverageRate)}`, replay.totalEvents > 0 && candidate.coverageRate >= policy.minCoverageRate);

  add('fixture_regressions', 'Broken human corrections', counts.fixture_regressed, `<= ${policy.maxFixtureRegressions}`,
    counts.fixture_regressed <= policy.maxFixtureRegressions);

  add('invariant_violations', 'Hard rules broken', candidate.invariantViolations, `<= ${policy.maxInvariantViolations}`,
    candidate.invariantViolations <= policy.maxInvariantViolations);

  // Keep missing cases separate in the report. Relaxing coverage alone
  // must not waive a clear loss of formerly correct answers.
  if (many && candidate.coverageRate >= policy.minCoverageRate) {
    const lost = replay.rows.filter(r => r.candidate.missing && r.clear === 'worse').length;
    if (lost && counts.got_worse <= policy.maxRegressions && counts.got_worse + lost > policy.maxRegressions) {
      add('missing_regressions', 'Cases that clearly got worse, with the ones that got no answer', counts.got_worse + lost, `<= ${policy.maxRegressions}`, false);
    }
  }
  add('baseline_regressions', many ? 'Cases that clearly got worse' : 'Cases that got worse', counts.got_worse, `<= ${policy.maxRegressions}`, counts.got_worse <= policy.maxRegressions);

  let worst = null;
  for (const [name, s] of Object.entries(replay.slices || {})) {
    if (many && !unlikely(s.chance)) continue;
    if (s.accuracyDelta < 0 && (!worst || s.accuracyDelta < worst.delta)) worst = { name, delta: s.accuracyDelta };
  }
  add('slice_regression', many ? 'Worst clear drop in one group' : 'Worst drop in one group', worst ? `${pct(worst.delta)} (${worst.name})` : '0.0%', `<= ${pct(policy.maxSliceAccuracyDrop)}`,
    !worst || -worst.delta <= policy.maxSliceAccuracyDrop + EPS);
  if (worst) checks.at(-1).group = worst.name;

  const deltaLimit = `>= ${pct(policy.minAccuracyDelta)}`;
  if (many && replay.accuracyDelta !== null && policy.minAccuracyDelta <= 0) {
    const low = replay.accuracyDelta < policy.minAccuracyDelta - EPS;
    const clear = low && unlikely(many.drop);
    add('accuracy_delta', 'Accuracy against today', `${replay.accuracyDelta >= 0 ? '+' : ''}${pct(replay.accuracyDelta)}${low ? (clear ? `, by chance ${odds(many.drop)}` : ', which can be chance') : ''}`, deltaLimit, !clear);
  } else if (replay.accuracyDelta !== null) {
    add('accuracy_delta', 'Accuracy against today', `${replay.accuracyDelta >= 0 ? '+' : ''}${pct(replay.accuracyDelta)}`, deltaLimit,
      replay.accuracyDelta >= policy.minAccuracyDelta - EPS);
  } else if (asked('minAccuracyDelta') && policy.minAccuracyDelta > 0) {
    add('accuracy_delta', 'Accuracy against today', 'no right answers recorded', deltaLimit, false);
  } else {
    skip('accuracy_delta', 'Accuracy against today', 'no right answers recorded', deltaLimit);
  }

  if (policy.requireStatSig && many) {
    add('better_than_chance', 'Better by more than chance', replay.accuracyDelta > 0 ? `by chance ${odds(many.gain)}` : 'not better', 'less than 1 in 40',
      replay.accuracyDelta > 0 && many.gain < 0.025);
  } else if (policy.requireStatSig) {
    const { pairedImprovements, pairedRegressions, mcnemar } = replay.stats;
    add('mcnemar_significance', 'Better by more than chance (McNemar)', `p=${mcnemar.pValue}`, 'p < 0.05 and more better than worse',
      pairedImprovements > pairedRegressions && mcnemar.pValue < 0.05);
  }

  // Sure and wrong. A limit somebody set is a limit; the built-in one only stops a version that is worse than today's.
  {
    const label = 'Sure but wrong (confidence >= 0.85)';
    const now = candidate.calibration.overconfidentErrorRate;
    const before = baseline.calibration.overconfidentErrorRate;
    const max = policy.maxOverconfidentErrorRate;
    const gaps = `confidence not recorded for ${candidate.confidenceMissing} judged answer${candidate.confidenceMissing === 1 ? '' : 's'}`;
    const lost = candidate.confidenceMissing > 0 && !baseline.confidenceMissing; // today's version has it, so a person should look
    if (asked('maxOverconfidentErrorRate')) {
      if (now !== null && candidate.confidenceMissing) add('overconfident_errors', label, gaps, `<= ${pct(max)}`, false);
      else if (now === null) add('overconfident_errors', label, 'no confidence recorded', `<= ${pct(max)}`, false);
      else add('overconfident_errors', label, pct(now), `<= ${pct(max)}`, now <= max + EPS);
    } else if (before !== null && lost && (now === null || now <= Math.max(max, before) + EPS || (many && !unlikely(many.overconfident)))) {
      add('overconfident_errors', label, gaps, `<= ${pct(max)}`, false, false);
    } else if (now === null || before === null) {
      skip('overconfident_errors', label, 'confidence not recorded for both versions', `<= ${pct(max)}`);
    } else if (many) {
      add('overconfident_errors', label, pct(now), `<= ${pct(Math.max(max, before))}, or chance`, now <= Math.max(max, before) + EPS || !unlikely(many.overconfident));
    } else {
      add('overconfident_errors', label, pct(now), `<= ${pct(Math.max(max, before))}`, now <= Math.max(max, before) + EPS);
    }
  }

  // Speed and cost. Nothing recorded is "not checked", unless the policy asks for it.
  // Gaps in the speed are never fine: the cases without a time are often the ones that ran out of it.
  const measured = (id, label, key, field, missing, show, gapsHold = false) => {
    const limit = `<= ${show(policy[key])}`;
    const value = candidate[field];
    const before = baseline[field];
    if (value === null) {
      if (asked(key)) add(id, label, 'not recorded', limit, false);
      else if (before !== null) add(id, label, 'not recorded, but today\'s version has it', limit, false, false); // a person should look
      else skip(id, label, 'not recorded', limit);
    } else if (missing && value <= policy[key] + EPS) {
      const gaps = `not recorded for ${missing} ${many ? 'answer' : 'case'}${missing === 1 ? '' : 's'}`;
      if (gapsHold || asked(key)) add(id, label, gaps, limit, false);
      else if (before !== null && !baseline.costMissing) add(id, label, gaps, limit, false, false);
      else skip(id, label, gaps, limit);
    } else {
      add(id, label, show(value), limit, value <= policy[key] + EPS);
    }
  };
  const ms = (v) => `${v} ms`;
  measured('p95_latency', 'Speed, 95 of 100 cases (p95)', 'maxP95LatencyMs', 'p95LatencyMs', candidate.latencyMissing, ms, true);
  measured('p99_latency', 'Speed, 99 of 100 cases (p99)', 'maxP99LatencyMs', 'p99LatencyMs', candidate.latencyMissing, ms, true);
  measured('cost_budget', 'Cost per 1,000 cases', 'maxCostPer1kUsd', 'costPer1kUsd', candidate.costMissing, (v) => `$${v.toFixed(2)}`);
  measured('max_unit_cost', 'Most expensive case', 'maxUnitCostUsd', 'maxUnitCostUsd', candidate.costMissing, (v) => `$${v.toFixed(4)}`);

  // These do not break anything, they ask for a person
  {
    const label = 'Would notice one case breaking';
    if (!many) skip('enough_answers', 'How much the answers vary by themselves', 'one answer per case, so a case that got worse can be chance', 'several answers per case');
    else {
      const { solid, unnoticed, needed } = many.blind;
      const fewest = Math.min(many.answers.baseline[0], many.answers.candidate[0]);
      const actual = !solid ? 'no case is right every time today' : unnoticed ? `${unnoticed} of ${solid} could break unnoticed (${fewest} answer${fewest === 1 ? '' : 's'} per case, about ${needed} needed)` : `${solid} of ${solid}`;
      if (policy.requireEnoughAnswers) add('enough_answers', label, actual, 'every case that is right every time today', !unnoticed, false);
      else skip('enough_answers', label, actual, 'every case that is right every time today');
    }
  }
  add('unreviewed_changes', 'Changed answers nobody has judged', counts.unlabelled_changed, `<= ${policy.maxUnreviewedChanges}`,
    counts.unlabelled_changed <= policy.maxUnreviewedChanges, false);
  add('soft_violations', 'Soft rules broken', candidate.softViolations, `<= ${policy.maxSoftViolations}`,
    candidate.softViolations <= policy.maxSoftViolations, false);
  const escalationRate = candidate.humanEscalations / (many ? candidate.answers || 1 : replay.totalEvents || 1);
  add('human_escalation_rate', 'Cases sent to a person', pct(escalationRate), `<= ${pct(policy.maxHumanEscalationRate)}`,
    escalationRate <= policy.maxHumanEscalationRate + EPS, false);

  const failed = [...checks.filter((c) => !c.ok && c.blocker), ...checks.filter((c) => !c.ok && !c.blocker)];
  const verdict = !failed.length ? 'SHIP' : failed[0].blocker ? 'HOLD' : 'ESCALATE';

  return {
    verdict,
    exitCode: verdict === 'SHIP' ? 0 : 1,
    policy,
    checks,
    reasons: failed.map((c) => `${c.label}: got ${c.actual} (limit ${c.limit})`),
    notChecked: checks.filter((c) => c.skipped).map((c) => `${c.label}: ${c.actual}`),
  };
}
