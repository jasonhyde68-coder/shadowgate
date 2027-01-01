#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { SCENARIOS, getScenario, scenarioLabels } from '../datasets/index.mjs';
import { runShadowReplay } from '../src/replay.mjs';
import { evaluateGate } from '../src/gate.mjs';
import { loadFixtures, createFixtureFromOverride, saveFixture, removeFixture, knownLabel } from '../src/fixtures.mjs';
import { renderTriageHtml } from '../src/report.mjs';
import { loadJsonl, byCase, recordedCase, runJsonlDiff } from '../src/jsonl.mjs';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const DEFAULT_FIXTURES_PATH = path.resolve(process.cwd(), 'fixtures', 'overrides.jsonl');
const OWN_DATA = ['baseline', 'candidate', 'rules', 'policy', 'fixtures', 'scenario', 'frontier-cost'];

/** What each command understands. true: stands alone. false: needs a value. */
const COMMANDS = {
  demo: {},
  diff: { ...Object.fromEntries(OWN_DATA.map((k) => [k, false])), report: false, json: true },
  check: { scenario: false, mode: false, fixtures: false, json: true },
  report: { scenario: false, mode: false, fixtures: false, out: false },
  override: { scenario: false, id: false, expect: false, rationale: false, fixtures: false, baseline: false, candidate: false, 'new-label': true, remove: true },
  ui: { ...Object.fromEntries(OWN_DATA.map((k) => [k, false])), port: false },
};

const USAGE = `shadowgate ${VERSION}

  diff      --baseline <old.jsonl> --candidate <new.jsonl> [--rules r.json] [--policy p.json]
            [--fixtures corrections.jsonl] [--scenario <name>] [--frontier-cost <usd>] [--report out.html] [--json]
  override  --baseline <old.jsonl> --id <case> --expect <answer> [--candidate <new.jsonl>] [--new-label]
            [--rationale "..."] [--scenario <name>] [--fixtures corrections.jsonl]
  override  --remove --id <case> [--scenario <name>] [--fixtures corrections.jsonl]
  ui        [--baseline <old.jsonl> --candidate <new.jsonl> ...] [--port 4310]
  demo | check | report     the built-in made-up examples: --scenario <name> --mode safe|regressed

Exit code: 0 SHIP, 1 HOLD or ESCALATE, 2 could not be checked.`;

/** A mistyped option stops the run. Ignoring it would mean a check that quietly did not happen. */
function parseArgs(argv) {
  const cmd = argv[2] || 'demo';
  if (argv.slice(2).some((a) => ['--help', '-h', 'help'].includes(a))) { console.log(USAGE); process.exit(0); }
  if (!Object.hasOwn(COMMANDS, cmd)) throw new Error(`Unknown command "${cmd}".\n\n${USAGE}`);
  const flags = {};
  for (let i = 3; i < argv.length; i++) {
    const key = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    if (!key || !Object.hasOwn(COMMANDS[cmd], key)) throw new Error(`"${argv[i]}" is not an option of ${cmd}.\n\n${USAGE}`);
    if (Object.hasOwn(flags, key)) throw new Error(`--${key} is there twice`);
    if (COMMANDS[cmd][key]) {
      flags[key] = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} needs a value`);
    flags[key] = value;
  }
  return { cmd, flags };
}

const resolved = (p) => (p ? path.resolve(p) : null);

function runScenario(scenarioId, mode, fixturesPath, fixturesRequired) {
  const sc = getScenario(scenarioId);
  if (!['safe', 'regressed'].includes(mode)) throw new Error(`Unknown mode "${mode}". Use safe or regressed`);
  const replay = runShadowReplay({
    scenario: sc.id,
    events: sc.events,
    fixtures: loadFixtures(fixturesPath, sc.id, { required: fixturesRequired }),
    baselineRunner: sc.baselineRunner,
    candidateRunner: mode === 'regressed' ? sc.regressedRunner : sc.candidateRunner,
    invariants: sc.invariants,
  });
  return { sc, replay, gate: evaluateGate(replay, sc.policy), notes: [], labels: scenarioLabels(sc), name: mode };
}

function runOwnData(flags, fixturesPath, fixturesRequired) {
  if (!flags.baseline || !flags.candidate) throw new Error(`--baseline and --candidate are both needed.\n\n${USAGE}`);
  let frontierUnitCostUsd = null;
  if (flags['frontier-cost'] !== undefined) {
    frontierUnitCostUsd = Number(flags['frontier-cost']);
    if (!(frontierUnitCostUsd > 0 && Number.isFinite(frontierUnitCostUsd))) throw new Error('--frontier-cost must be a price in dollars per case');
  }
  const res = runJsonlDiff({
    baselinePath: resolved(flags.baseline),
    candidatePath: resolved(flags.candidate),
    rulesPath: resolved(flags.rules),
    policyPath: resolved(flags.policy),
    fixturesPath,
    fixturesRequired,
    scenario: flags.scenario || 'jsonl-diff',
    frontierUnitCostUsd,
  });
  const sc = {
    id: res.replay.scenario,
    title: `${path.basename(flags.baseline)} -> ${path.basename(flags.candidate)}`,
    reference: `today: ${flags.baseline} · new: ${flags.candidate}`,
    source: { baseline: flags.baseline, candidate: flags.candidate, fixtures: flags.fixtures || null },
  };
  const labels = new Set(res.replay.rows.flatMap((r) => [r.expected, ...[...r.baseline.answers, ...r.candidate.answers].map((a) => (a.missing ? undefined : a.label))]).filter((l) => l !== undefined && l !== null));
  return { sc, ...res, labels, name: path.basename(flags.candidate) };
}

const pct = (x) => (x === null ? 'not known' : `${(x * 100).toFixed(1)}%`);

/** Names come from the data. Without control characters, so that one cannot rewrite what the screen says. */
const plain = (v) => String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '?');
const SHOWN = 10;

/** The cases behind the verdict, worst kind first: which one, and what happened to it. */
function casesToLookAt(replay) {
  const times = (v) => `${v.right} of ${v.of}`;
  const rules = (v) => v.violations.map((x) => x.code).join(', ');
  const kinds = [[], [], [], [], []];
  for (const r of replay.rows) {
    const { baseline: was, candidate: now } = r;
    const worse = replay.repeated ? r.clear === 'worse' : r.comparable && !now.missing && was.correct && !now.correct;
    const change = replay.repeated ? `right ${was.missing ? 'not asked' : times(was)} today, ${times(now)} now` : `${was.missing ? 'not asked' : was.says} today, ${now.says} now${r.expected === undefined ? '' : `, right is ${r.expected}`}`;
    if (r.status === 'fixture_regressed') kinds[0].push([r.id, `a correction is broken: ${change}`]);
    else if (r.status === 'invariant_violated') kinds[1].push([r.id, `breaks ${rules(now)}: ${change}`]);
    else if (r.status === 'missing_candidate') kinds[3].push([r.id, now.missing ? 'no answer' : `${now.answers.filter((a) => a.missing).length} of ${now.of} answers missing`]);
    else if (worse) kinds[2].push([r.id, change]);
    else if (r.status === 'unlabelled_changed') kinds[4].push([r.id, `${was.missing ? 'not asked' : was.says} today, ${now.says} now, nobody has said what is right`]);
    else if (now.needsHuman) kinds[4].push([r.id, 'needs human review']);
    else if (now.violations.length) kinds[4].push([r.id, `soft rule ${rules(now)}`]);
  }
  const all = kinds.flat().map(([id, what]) => plain(`${id}: ${what}`));
  return all.length > SHOWN ? [...all.slice(0, SHOWN), `and ${all.length - SHOWN} more. --report out.html shows them all`] : all;
}

function printSummary({ sc, replay, gate, notes, name }) {
  const c = replay.candidate;
  console.log(`\n[${gate.verdict}] ${sc.title} (${sc.id} · candidate=${name})`);
  console.log(`  Ref:       ${sc.reference}`);
  console.log(
    `  Accuracy:  ${pct(replay.baseline.accuracy)} -> ${pct(c.accuracy)}` +
      (replay.accuracyDelta === null ? ' (no right answers recorded)' : ` (${replay.accuracyDelta >= 0 ? '+' : ''}${pct(replay.accuracyDelta)}, ${c.judged} of ${replay.totalEvents} cases have a right answer)`)
  );
  console.log(
    `  Diff:      better=${replay.counts.improved}, worse=${replay.counts.got_worse}${replay.repeated ? `, lower_but_maybe_chance=${replay.repeated.lower}` : ''}, missing=${replay.counts.missing_candidate}, rules_broken=${c.invariantViolations}, unjudged_changes=${replay.counts.unlabelled_changed}`
  );
  console.log(`  Locked:    ${replay.lockedFixturesCount} human corrections checked, ${replay.counts.fixture_regressed} broken`);
  console.log(
    `  Ops:       p95=${c.p95LatencyMs === null ? 'not recorded' : `${c.p95LatencyMs}ms`}, cost=${c.costPer1kUsd === null ? 'not recorded' : `$${c.costPer1kUsd.toFixed(2)}/1k`}` +
      (replay.costSavingsVsFrontierPct === null ? '' : ` (${replay.costSavingsVsFrontierPct}% less than $${replay.frontierUnitCostUsd} for every case)`)
  );
  if (Object.keys(c.tierCounts).some((t) => t !== 'candidate')) console.log(`  Routing:   ${JSON.stringify(c.tierCounts)}`);
  const list = (title, items) => items.length && console.log(`  ${title}:\n${items.map((r) => `    - ${r}`).join('\n')}`);
  list(gate.verdict === 'ESCALATE' ? 'A person has to look' : 'Blockers', gate.reasons);
  if (gate.verdict !== 'SHIP') list('Look at', casesToLookAt(replay));
  list('Not checked', gate.notChecked);
  list('Notes', notes);
}

const html = (view, interactive = false) =>
  renderTriageHtml({ scenarioMeta: view.sc, replay: view.replay, gate: view.gate, notes: view.notes, labels: view.labels, candidateMode: view.name, interactive });

function printResult(view, flags, extra = {}) {
  if (flags.json) console.log(JSON.stringify({ ...extra, gate: view.gate, notes: view.notes, summary: view.replay }, null, 2));
  else printSummary(view);
}

function serve(flags, fixturesPath, fixturesRequired) {
  const port = Number(flags.port ?? 4310);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be a number from 1 to 65535');
  const own = Boolean(flags.baseline || flags.candidate);
  // A check needs its corrections file. This page may also start a new one, and says so.
  const view = (scenario, mode, strict = false) => (own ? runOwnData(flags, fixturesPath, strict) : runScenario(scenario, mode, fixturesPath, strict));
  view('fraud-radar', 'regressed', fixturesRequired && own && fs.existsSync(fixturesPath));
  if (fixturesRequired && !fs.existsSync(fixturesPath)) console.log(`No corrections yet. The first one starts ${fixturesPath}`);

  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const reply = (res, code, type, body) => {
    res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    res.end(body);
  };
  const json = (res, code, body) => reply(res, code, 'application/json', JSON.stringify(body));

  const server = http.createServer((req, res) => {
    // Only this page, opened on this computer, may read or write here. Other websites in the same browser may not.
    if (!hosts.includes(req.headers.host)) return reply(res, 403, 'text/plain', 'Open this page at 127.0.0.1');
    const url = new URL(req.url || '/', `http://${hosts[0]}`);

    if (url.pathname === '/api/override') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Only POST' });
      const from = req.headers.origin;
      if (!from || !hosts.some((h) => from === `http://${h}`)) return json(res, 403, { ok: false, error: 'Not from this page' });
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(res, 415, { ok: false, error: 'JSON only' });
      let size = 0;
      const parts = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 65536) parts.push(chunk);
      });
      req.on('end', () => {
        if (size > 65536) return json(res, 413, { ok: false, error: 'Too long' });
        try {
          const ask = JSON.parse(Buffer.concat(parts).toString('utf8'));
          const v = view(ask.scenario, 'safe');
          if (ask.remove === true) {
            if (!removeFixture(fixturesPath, v.sc.id, ask.id)) throw new Error('There is no correction for this case');
            return json(res, 200, { ok: true });
          }
          const row = v.replay.rows.find((r) => r.id === String(ask.id));
          if (!row) throw new Error('Case not found');
          const { _fromFixture, ...event } = row.event;
          const fixture = createFixtureFromOverride({
            id: row.id,
            scenario: v.sc.id,
            event,
            expectedDecision: knownLabel(ask.expectedDecision, v.labels),
            rationale: ask.rationale || 'Locked from the ShadowGate page',
          });
          saveFixture(fixturesPath, fixture);
          json(res, 200, { ok: true, fixture });
        } catch (err) {
          json(res, 400, { ok: false, error: err.message });
        }
      });
      return;
    }

    if (url.pathname !== '/') return reply(res, 404, 'text/plain', 'Not here');
    try {
      reply(res, 200, 'text/html; charset=utf-8', html(view(url.searchParams.get('scenario') || 'fraud-radar', url.searchParams.get('mode') || 'regressed'), true));
    } catch (err) {
      reply(res, 400, 'text/plain; charset=utf-8', err.message);
    }
  });
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Pick another with --port` : err.message);
    process.exit(2);
  });
  server.listen(port, '127.0.0.1', () => console.log(`ShadowGate page: http://127.0.0.1:${port}`));
}

function override(flags, fixturesPath) {
  const own = Boolean(flags.baseline);
  const scenario = flags.scenario || (own || flags.remove ? 'jsonl-diff' : null);
  if (!scenario || !flags.id || (!flags.expect && !flags.remove)) throw new Error(`override needs a case and an answer.\n\n${USAGE}`);
  if (flags.remove) {
    if (!removeFixture(fixturesPath, scenario, flags.id)) throw new Error(`There is no correction ${scenario}/${flags.id} in ${fixturesPath}`);
    console.log(`Took back correction ${scenario}/${flags.id} in ${fixturesPath}`);
    return;
  }
  let event;
  let labels;
  if (own) {
    const base = loadJsonl(resolved(flags.baseline));
    const all = [...base, ...(flags.candidate ? loadJsonl(resolved(flags.candidate)) : [])];
    const rec = byCase(base, flags.baseline).get(flags.id)?.record;
    event = rec && recordedCase(rec);
    labels = new Set(all.flatMap((r) => [r.label, r.expected]).filter((l) => l !== undefined && l !== null));
  } else {
    const sc = getScenario(scenario);
    event = sc.events.find((e) => e.id === flags.id);
    labels = scenarioLabels(sc);
  }
  if (!event) throw new Error(`Case "${flags.id}" not found in ${own ? flags.baseline : `"${scenario}"`}`);
  const expectedDecision = knownLabel(flags.expect, labels, { allowNew: flags['new-label'] });
  saveFixture(fixturesPath, createFixtureFromOverride({ id: flags.id, scenario, event, expectedDecision, rationale: flags.rationale || 'Locked from the command line' }));
  console.log(`Locked correction ${scenario}/${flags.id} => ${expectedDecision} in ${fixturesPath}\nCommit this file, so the check finds it everywhere.`);
}

function main() {
  const { cmd, flags } = parseArgs(process.argv);
  const named = flags.fixtures !== undefined;
  const fixturesPath = named ? path.resolve(flags.fixtures) : DEFAULT_FIXTURES_PATH;

  if (cmd === 'ui') return serve(flags, fixturesPath, named);
  if (cmd === 'override') return override(flags, fixturesPath);

  if (cmd === 'demo') {
    console.log(`ShadowGate ${VERSION}: the built-in examples. Cases, answers, costs and speeds are made up.`);
    for (const id of Object.keys(SCENARIOS)) {
      for (const mode of ['safe', 'regressed']) printSummary(runScenario(id, mode, fixturesPath, false));
    }
    const out = path.resolve(process.cwd(), 'shadowgate-report.html');
    fs.writeFileSync(out, html(runScenario('fraud-radar', 'regressed', fixturesPath, false)), 'utf8');
    console.log(`\nReport: ${out}`);
    return;
  }

  if (cmd === 'diff') {
    const view = runOwnData(flags, fixturesPath, named);
    printResult(view, flags);
    if (flags.report) {
      fs.writeFileSync(path.resolve(flags.report), html(view), 'utf8');
      if (!flags.json) console.log(`  Report:    ${path.resolve(flags.report)}`);
    }
    process.exitCode = view.gate.exitCode;
    return;
  }

  const view = runScenario(flags.scenario || 'fraud-radar', flags.mode || 'safe', fixturesPath, named);
  if (cmd === 'check') {
    printResult(view, flags, { scenario: view.sc.id, mode: view.name });
    process.exitCode = view.gate.exitCode;
    return;
  }
  const out = path.resolve(flags.out || 'shadowgate-report.html');
  fs.writeFileSync(out, html(view), 'utf8');
  console.log(`Report: ${out} (${view.gate.verdict})`);
}

try {
  main();
} catch (err) {
  console.error(`Could not be checked: ${err.message}`);
  process.exitCode = 2;
}
