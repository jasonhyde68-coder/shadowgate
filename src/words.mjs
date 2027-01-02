/** The verdict for people: which questions are behind it, and why, in plain sentences. The command line and the report both use this. */

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const SMALL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export const count = (n, one, more = `${one}s`) => `${SMALL[n] || n} ${n === 1 ? one : more}`;
export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The cases behind the verdict, worst kind first: which one, and what happened to it. `short` leaves out the answers, for where they are shown anyway. */
export function casesBehind(replay, gate) {
  const failed = new Map(gate?.checks.filter(c => !c.ok).map(c => [c.id, c]));
  const group = failed.get('slice_regression')?.group;
  // Show contributors to an aggregate drop only if no individual drop explains it.
  const aggregateOnly = (group !== undefined || failed.has('accuracy_delta')) &&
    !replay.rows.some(r => r.clear === 'worse' && (group === undefined || String(r.stakes) === group));
  const times = (v) => `${v.right} of ${v.of}`;
  const rules = (v) => v.violations.map((x) => x.code).join(', ');
  const kinds = [[], [], [], [], []];
  for (const row of replay.rows) {
    const { baseline: was, candidate: now } = row;
    const worse = replay.repeated ? row.clear === 'worse' : row.comparable && !now.missing && was.correct && !now.correct;
    const change = replay.repeated ? `right ${was.missing ? 'not asked' : times(was)} today, ${times(now)} now` : `${was.missing ? 'not asked' : was.says} today, ${now.says} now${row.expected === undefined ? '' : `, right is ${row.expected}`}`;
    const gone = now.answers.filter((a) => a.missing).length;
    const lost = gone ? `${gone} of ${now.of} answers missing` : '';
    const put = (kind, why, more = '') => kinds[kind].push({ row, what: [why, more].filter(Boolean).join(': '), short: capital(more && replay.repeated ? [why, more].filter(Boolean).join(': ') : why || 'right today, wrong now') });
    if (row.status === 'fixture_regressed') put(0, 'a correction is broken', change);
    else if (row.status === 'invariant_violated') put(1, `breaks ${rules(now)}`, change);
    else if (worse && !now.missing) put(2, '', lost ? `${change}, ${lost}` : change); // also when an answer is missing on top of it
    else if (row.status === 'missing_candidate') put(3, now.missing ? 'no answer' : lost);
    else if (row.status === 'unlabelled_changed') kinds[4].push({ row, what: `${was.missing ? 'not asked' : was.says} today, ${now.says} now, nobody has said what is right`, short: 'Nobody has said what is right' });
    else if (aggregateOnly && row.comparable && now.right / now.of < was.right / was.of &&
      (group === undefined || String(row.stakes) === group)) {
      put(3, 'scored lower', change);
    }
    else if (failed.has('max_unit_cost') && now.answers.some(a => a.costUsd > failed.get('max_unit_cost').above)) put(3, 'over the cost limit for one answer');
    else if (failed.has('overconfident_errors') && now.answers.some(a => a.correct === false && a.confidence >= 0.85)) put(3, 'wrong while it was sure');
    else if (failed.has('overconfident_errors') && now.answers.some(a => !a.missing && a.correct !== null && a.confidence === null)) put(3, 'confidence not recorded');
    else if (failed.has('cost_budget') && now.answers.some(a => a.costUsd * 1000 > failed.get('cost_budget').above)) put(3, 'costs more than the average may be');
    else if ((failed.has('cost_budget') || failed.has('max_unit_cost')) && now.answers.some(a => !a.missing && a.costUsd === null)) put(3, 'cost not recorded');
    else if ((failed.has('p95_latency') && now.answers.some(a => a.latencyMs > failed.get('p95_latency').above)) ||
      (failed.has('p99_latency') && now.answers.some(a => a.latencyMs > failed.get('p99_latency').above))) put(3, 'slower than the limit');
    else if ((failed.has('p95_latency') || failed.has('p99_latency')) && now.answers.some(a => !a.missing && a.latencyMs === null)) put(3, 'speed not recorded');
    else if (now.needsHuman) put(4, 'needs human review');
    else if (now.violations.length) put(4, `soft rule ${rules(now)}`);
  }
  return kinds.flat();
}

/** Scored lower, possibly by chance. The largest drop first. */
export function casesLower(replay) {
  const drop = (r) => r.baseline.right / r.baseline.of - r.candidate.right / r.candidate.of;
  return replay.rows.filter((r) => r.status === 'maybe_worse').sort((a, b) => drop(b) - drop(a))
    .map((row) => ({ row, what: `right ${row.baseline.right} of ${row.baseline.of} today, ${row.candidate.right} of ${row.candidate.of} now` }));
}

/** One failed check as a sentence. Says only what the check knows: a missing number is not a slow or an expensive version. */
function sentence(check, { replay, policy }) {
  const { counts, candidate, baseline } = replay;
  const clearly = replay.repeated ? 'clearly ' : '';
  const measured = /^\$?\d/.test(String(check.actual));
  const luck = replay.repeated || check.blocker ? '' : ', which can be chance'; // one answer per case
  const ownLimit = (...keys) => keys.some((k) => policy[k] !== null);
  switch (check.id) {
    case 'missing_regressions': return `${count(check.actual - counts.got_worse, 'question')} that went well today got no answer`;
    case 'coverage_rate': {
      const n = Math.max(counts.missing_candidate, candidate.missingCount);
      return n ? `${count(n, 'question')} ${n === 1 ? 'is' : 'are'} missing answers` : 'there was nothing to compare';
    }
    case 'fixture_regressions':
      return `${count(counts.fixture_regressed, 'locked correction')} ${counts.fixture_regressed === 1 ? 'is' : 'are'} broken`;
    case 'invariant_violations':
      return candidate.invariantViolations === 1 ? 'a hard rule was broken' : `hard rules were broken ${count(candidate.invariantViolations, 'time')}`;
    case 'baseline_regressions':
      return `${count(counts.got_worse, 'question')} ${clearly}got worse${luck}`;
    case 'slice_regression': {
      const s = replay.slices[check.group];
      const who = Object.keys(replay.slices).length === 1 ? 'the overall score' : `the group “${check.group}”`; // one group is everything
      return `${who} ${clearly}dropped, from ${pct(s.baselineAccuracy)} to ${pct(s.candidateAccuracy)} right${luck}`;
    }
    case 'accuracy_delta':
      if (replay.accuracyDelta === null) return 'no right answers were recorded';
      if (replay.accuracyDelta >= 0) return 'the overall score did not rise enough';
      return `the overall score ${policy.minAccuracyDelta <= 0 ? clearly : ''}dropped, from ${pct(baseline.accuracy)} to ${pct(candidate.accuracy)} right${luck}`;
    case 'batches':
      return 'wrong answers come together in the same batches, so the answers depend on each other and prove less than they seem to';
    case 'possible_drop':
      return 'with these answers, a larger drop than you allow cannot be ruled out';
    case 'right_answers':
      return 'no right answers were recorded, so nobody can say whether it got worse';
    case 'better_than_chance':
    case 'mcnemar_significance':
      return 'it is not better by more than chance';
    case 'overconfident_errors':
      return measured ? `too many answers are wrong and sure at the same time${luck}` : 'its confidence was not recorded for every answer';
    case 'p95_latency':
    case 'p99_latency':
      return measured ? (ownLimit('maxP95LatencyMs', 'maxP99LatencyMs') ? 'it is too slow' : 'it is much slower than today') : 'its speed was not recorded for every answer';
    case 'cost_budget':
    case 'max_unit_cost':
      return measured ? (ownLimit('maxCostPer1kUsd', 'maxUnitCostUsd') ? 'it costs too much' : 'it costs much more than today') : 'its cost was not recorded for every answer';
    case 'enough_answers':
      return 'with this few answers, a question could break completely without being noticed';
    case 'unreviewed_changes':
      return `${count(counts.unlabelled_changed, 'answer')} changed, and nobody has judged ${counts.unlabelled_changed === 1 ? 'it' : 'them'}`;
    case 'soft_violations':
      return candidate.softViolations === 1 ? 'a soft rule was broken' : `soft rules were broken ${count(candidate.softViolations, 'time')}`;
    case 'human_escalation_rate':
      return 'it sends too many questions to a person';
    default:
      return `${check.label}: ${check.actual}`;
  }
}

/** Lost answers pull the groups and the whole down with them, so they are named before those. */
const HEAVIEST = ['fixture_regressions', 'invariant_violations', 'baseline_regressions', 'missing_regressions', 'coverage_rate', 'slice_regression', 'accuracy_delta'];
const weight = (c) => (c.blocker ? 0 : 100) + (HEAVIEST.includes(c.id) ? HEAVIEST.indexOf(c.id) : HEAVIEST.length);

/** Why this verdict, the heaviest reason first. */
export function whyInWords(gate, replay) {
  const failed = gate.checks.filter((c) => !c.ok).sort((a, b) => weight(a) - weight(b));
  const all = failed.map((c) => sentence(c, { replay, policy: gate.policy }));
  const [first = 'everything that could be checked has passed', ...also] = new Set(all);
  return { first, also };
}
