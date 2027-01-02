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
  maxPossibleDrop: null, // null: no limit until you set one, because only you know what is right for your product
  maxP95LatencyMs: null,
  maxP99LatencyMs: null,
  maxCostPer1kUsd: null,
  maxUnitCostUsd: null,
  maxLatencyRatio: 2, // against today, as long as you set no limit of your own
  maxCostRatio: 2,
  maxOverconfidentErrorRate: 0.1,
  minAccuracyDelta: 0,
  requireStatSig: false,
  requireEnoughAnswers: true,
  requireRightAnswers: true,
  maxHumanEscalationRate: 0.35,
};

const EPS = 1e-9; // so that 0.05 measured as 0.04999999 still counts as 0.05
const pct = (x) => `${(x * 100).toFixed(1)}%`;
/** Never rounds a shortfall away: one case missing of 30,000 is not "100.0%". */
const share = (have, all) => (have === all ? pct(all ? 1 : 0) : `${Math.min(99.9, (have / (all || 1)) * 100).toFixed(1)}% (${have} of ${all})`);

/** null switches these off. */
const CAN_BE_OFF = [...Object.keys(DEFAULT_POLICY).filter((k) => DEFAULT_POLICY[k] === null), 'maxLatencyRatio', 'maxCostRatio'];

export function checkPolicy(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('The policy must be a JSON object');
  for (const [key, value] of Object.entries(policy)) {
    if (!Object.hasOwn(DEFAULT_POLICY, key)) {
      throw new Error(`The policy has unknown setting "${key}". Known: ${Object.keys(DEFAULT_POLICY).join(', ')}`);
    }
    if (value === null && CAN_BE_OFF.includes(key)) continue;
    const wanted = DEFAULT_POLICY[key] === null ? 'number' : typeof DEFAULT_POLICY[key];
    if (typeof value !== wanted || (wanted === 'number' && !Number.isFinite(value))) {
      throw new Error(`Policy setting "${key}" must be ${wanted === 'number' ? 'a number' : 'true or false'}`);
    }
  }
  return policy;
}

/** A chance with what it assumes, because it is not the chance that nothing changed. */
const chance = (p) => `p ${p < 0.0001 ? '< 0.0001' : `= ${Number(p.toPrecision(2))}`} assuming no change`;
const points = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}`;

/**
 * With several answers per case, a drop has to be larger than the answers vary anyway before it holds a version.
 * With one answer per case nobody knows how much they vary. Then a drop that can be chance asks for a person, and only
 * one that chance hardly explains holds. A limit somebody set in the policy always holds.
 * Rules and human corrections stay absolute: one wrong answer is enough.
 */
export function evaluateGate(replay, policyOverrides = {}) {
  checkPolicy(policyOverrides);
  const policy = { ...DEFAULT_POLICY, ...policyOverrides };
  const asked = (key) => Object.hasOwn(policyOverrides, key);
  const { baseline, candidate, counts } = replay;
  const many = replay.repeated || null; // null: one answer per case
  const luck = many || replay.single;
  const unlikely = (p) => p <= luck.level + EPS;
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
  const once = (key, p) => many || asked(key) || unlikely(p); // does it hold, or ask for a person?
  const maybe = (stops, p) => (many || stops || p === undefined ? '' : `, which can be chance (${chance(p)})`);
  {
    const ok = counts.got_worse <= policy.maxRegressions;
    const stops = once('maxRegressions', luck.drop);
    add('baseline_regressions', many ? 'Cases that clearly got worse' : 'Cases that got worse', `${counts.got_worse}${ok ? '' : maybe(stops, luck.drop)}`, `<= ${policy.maxRegressions}`, ok, stops);
  }

  let worst = null;
  for (const [name, s] of Object.entries(replay.slices || {})) {
    if (many && !unlikely(s.chance)) continue;
    const clear = unlikely(s.chance); // one that luck hardly explains goes before a larger one that can be chance
    if (s.accuracyDelta < 0 && (!worst || (clear !== worst.clear ? clear : s.accuracyDelta < worst.delta))) worst = { name, delta: s.accuracyDelta, clear, chance: s.chance };
  }
  {
    const ok = !worst || -worst.delta <= policy.maxSliceAccuracyDrop + EPS;
    const stops = !worst || once('maxSliceAccuracyDrop', worst.chance);
    add('slice_regression', many ? 'Worst clear drop in one group' : 'Worst drop in one group', worst ? `${pct(worst.delta)} (${worst.name})${ok ? '' : maybe(stops, worst.chance)}` : '0.0%', `<= ${pct(policy.maxSliceAccuracyDrop)}`, ok, stops);
  }
  if (worst) checks.at(-1).group = worst.name;

  const deltaLimit = `>= ${pct(policy.minAccuracyDelta)}`;
  if (many && replay.accuracyDelta !== null && policy.minAccuracyDelta <= 0) {
    const low = replay.accuracyDelta < policy.minAccuracyDelta - EPS;
    const clear = low && unlikely(many.drop);
    add('accuracy_delta', 'Accuracy against today', `${replay.accuracyDelta >= 0 ? '+' : ''}${pct(replay.accuracyDelta)}${low ? (clear ? `, ${chance(many.drop)}` : ', which can be chance') : ''}`, deltaLimit, !clear);
  } else if (replay.accuracyDelta !== null) {
    const ok = replay.accuracyDelta >= policy.minAccuracyDelta - EPS;
    const stops = once('minAccuracyDelta', luck.drop);
    add('accuracy_delta', 'Accuracy against today', `${replay.accuracyDelta >= 0 ? '+' : ''}${pct(replay.accuracyDelta)}${ok ? '' : maybe(stops, luck.drop)}`, deltaLimit, ok, stops);
  } else if (asked('minAccuracyDelta') && policy.minAccuracyDelta > 0) {
    add('accuracy_delta', 'Accuracy against today', 'no right answers recorded', deltaLimit, false);
  } else {
    skip('accuracy_delta', 'Accuracy against today', 'no right answers recorded', deltaLimit);
  }

  // No worse than X: shown only when the whole 95% range of the change stays above it. Too few answers is no proof of harm, so a person decides.
  const range = replay.interval;
  if (policy.maxPossibleDrop !== null && !range) add('possible_drop', 'How much worse it could be', 'no right answers recorded', `at most ${(policy.maxPossibleDrop * 100).toFixed(1)} points worse`, false, false);
  else if (policy.maxPossibleDrop !== null) add('possible_drop', 'How much worse it could be', `between ${points(range.low)} and ${points(range.high)} points (95% interval)`, `at most ${(policy.maxPossibleDrop * 100).toFixed(1)} points worse`, range.low >= -policy.maxPossibleDrop - EPS, false);

  if (policy.requireStatSig && many) {
    add('better_than_chance', 'Better by more than chance', replay.accuracyDelta > 0 ? chance(many.gain) : 'not better', 'p < 0.025',
      replay.accuracyDelta > 0 && many.gain < 0.025);
  } else if (policy.requireStatSig) {
    const { pairedImprovements, pairedRegressions, mcnemar } = replay.stats;
    add('mcnemar_significance', 'Better by more than chance (McNemar)', chance(mcnemar.pValue), 'p < 0.05 and more better than worse',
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
      const ok = now <= Math.max(max, before) + EPS;
      const stops = unlikely(luck.overconfident);
      add('overconfident_errors', label, `${pct(now)}${ok ? '' : maybe(stops, luck.overconfident)}`, `<= ${pct(Math.max(max, before))}`, ok, stops);
    }
  }

  // Speed and cost. A limit somebody set is a limit. Without one, a person looks when it is far above today's, and the
  // numbers are shown. Nobody else can know whether 250 ms or 5 dollars is a lot for this product.
  // Gaps in the speed are never fine: the cases without a time are often the ones that ran out of it.
  const measured = (id, label, key, field, gap, show, ratio, gapsHold = false) => {
    const value = candidate[field];
    const before = baseline[field];
    const missing = candidate[gap];
    const gaps = `not recorded for ${missing} ${many ? 'answer' : 'case'}${missing === 1 ? '' : 's'}`;
    if (policy[key] !== null) {
      const limit = `<= ${show(policy[key])}`;
      if (value === null) add(id, label, 'not recorded', limit, false);
      else if (missing && value <= policy[key] + EPS) add(id, label, gaps, limit, false);
      else add(id, label, show(value), limit, value <= policy[key] + EPS);
      checks.at(-1).above = policy[key];
      return;
    }
    if (ratio === null) return; // no limit set: nothing to check
    const limit = `<= ${ratio} times today's`;
    if (value === null && before === null) skip(id, label, 'not recorded', limit);
    else if (value === null) add(id, label, "not recorded, but today's version has it", limit, false, false);
    else if (missing > baseline[gap]) add(id, label, gaps, limit, false, gapsHold);
    else if (missing) skip(id, label, gaps, limit);
    else if (before === null) skip(id, label, `${show(value)}, and today's was not recorded`, limit);
    else {
      add(id, label, `${show(value)}, today ${show(before)}`, limit, value <= before * ratio + EPS, asked(ratioKey[key]));
      checks.at(-1).above = before * ratio;
    }
  };
  const ratioKey = { maxP95LatencyMs: 'maxLatencyRatio', maxCostPer1kUsd: 'maxCostRatio' };
  const ms = (v) => `${v} ms`;
  measured('p95_latency', 'Speed, 95 of 100 cases (p95)', 'maxP95LatencyMs', 'p95LatencyMs', 'latencyMissing', ms, policy.maxLatencyRatio, true);
  measured('p99_latency', 'Speed, 99 of 100 cases (p99)', 'maxP99LatencyMs', 'p99LatencyMs', 'latencyMissing', ms, null); // a few slow answers decide this one, so it is only judged against a limit
  measured('cost_budget', 'Cost per 1,000 cases', 'maxCostPer1kUsd', 'costPer1kUsd', 'costMissing', (v) => `$${v.toFixed(2)}`, policy.maxCostRatio);
  measured('max_unit_cost', 'Most expensive case', 'maxUnitCostUsd', 'maxUnitCostUsd', 'costMissing', (v) => `$${v.toFixed(4)}`, null);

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

  if (replay.accuracyDelta === null) {
    const none = ['right_answers', 'Cases with a right answer', 'none, so nobody can say whether it got worse', 'at least one'];
    if (policy.requireRightAnswers) add(...none, false, false);
    else skip(...none);
  }
  if (many && many.clumping !== null) {
    const p = many.clumping;
    add('batches', 'Wrong answers spread over the batches', p > 0.01 ? 'yes' : `no, they come together (p ${p < 0.001 ? '< 0.001' : `= ${Number(p.toPrecision(2))}`} if answers did not depend on each other)`, 'p > 0.01', p > 0.01, false);
  }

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
