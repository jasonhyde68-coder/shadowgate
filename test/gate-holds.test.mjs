// Every way the gate was once fooled, or once stopped a good version. One test each.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { runShadowReplay, evaluateGate, compileRule, renderTriageHtml } from '../src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'shadowgate.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowgate-holds-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

let n = 0;
const lines = (rows) => {
  const p = path.join(dir, `${++n}.jsonl`);
  fs.writeFileSync(p, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return p;
};
const file = (value) => {
  const p = path.join(dir, `${++n}.json`);
  fs.writeFileSync(p, JSON.stringify(value));
  return p;
};
const cli = (args, cwd = dir) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr, verdict: (r.stdout.match(/\[(SHIP|HOLD|ESCALATE)\]/) || [])[1] };
};
const diff = (base, cand, ...more) => cli(['diff', '--baseline', base, '--candidate', cand, ...more]);
const rows = (count, change = () => ({})) =>
  Array.from({ length: count }, (_, i) => ({
    id: `e${i}`, label: 'APPROVE', expected: 'APPROVE', confidence: 0.9, latencyMs: 10, costUsd: 0.0001, event: { amountUsd: 50 }, ...change(i),
  }));
const risky = (i) => (i < 5 ? { label: 'BLOCK', expected: 'BLOCK', stakes: 'high', event: { amountUsd: 5000 } } : {});
const BASE = lines(rows(20, risky));
const BIG = { code: 'BIG', whenLabel: 'APPROVE', all: [{ field: 'amountUsd', op: '>=', value: 1500 }] };

test('the same answers ship', () => assert.equal(diff(BASE, BASE).verdict, 'SHIP'));

// --- must not ship ---

test('missing cases hold, and the report calls them missing', () => {
  const report = path.join(dir, 'missing.html');
  const r = diff(BASE, lines(rows(20, risky).slice(1)), '--report', report);
  assert.equal(r.verdict, 'HOLD');
  const card = fs.readFileSync(report, 'utf8').split('<span class="trace-id">e0</span>')[1];
  assert.equal(card.match(/st-pill [^>]*>([^<]*)/)[1], 'MISSING');
});

test('one missing case among 30,000 is not rounded away', () => {
  const events = Array.from({ length: 30000 }, (_, i) => ({ id: `m${i}`, expected: 'A' }));
  const ok = () => ({ label: 'A', latencyMs: 1, costUsd: 0 });
  const replay = runShadowReplay({ events, baselineRunner: ok, candidateRunner: (e) => (e.id === 'm7' ? { missing: true } : ok()) });
  const gate = evaluateGate(replay);
  assert.equal(gate.verdict, 'HOLD');
  assert.match(gate.reasons[0], /29999 of 30000/);
});

test('two empty files hold', () => assert.equal(diff(lines([]), lines([])).verdict, 'HOLD'));

test('the candidate cannot bring its own right answers', () => {
  const r = diff(BASE, lines(rows(20)), '--policy', file({ maxRegressions: 0 }));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /own right answer for 5 cases/);
  assert.equal(diff(BASE, lines(rows(20))).verdict, 'ESCALATE', 'five of twenty, asked once: a person has to look');
});

test('the candidate cannot describe a case differently to get past a rule', () => {
  const base = lines(rows(4, () => ({ expected: undefined, label: 'BLOCK', event: { amountUsd: 5000 } })));
  const r = diff(base, lines(rows(4, () => ({ expected: undefined, event: { amountUsd: 5 } }))), '--rules', file([BIG]));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /describes 4 cases differently/);
});

test('a field only the candidate has does not settle a rule', () => {
  const base = lines(rows(1, () => ({ event: undefined })));
  assert.equal(diff(base, lines(rows(1)), '--rules', file([BIG])).verdict, 'HOLD');
});

test('the candidate cannot call important cases normal', () => {
  const base = lines(rows(100, (i) => ({ stakes: i < 20 ? 'high' : 'normal', ...(i >= 20 && i < 50 ? { label: 'BLOCK' } : {}) })));
  const cand = lines(rows(100, (i) => ({ stakes: 'normal', ...(i < 10 ? { label: 'BLOCK' } : {}) })));
  const r = diff(base, cand, '--policy', file({ maxRegressions: 20 }));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Worst drop in one group: got -50\.0% \(high\)/);
});

test('changed answers without a right answer go to a person, and are not counted as right', () => {
  const base = lines(rows(20, () => ({ expected: undefined })));
  const changed = diff(base, lines(rows(20, () => ({ expected: undefined, label: 'BLOCK' }))));
  assert.equal(changed.verdict, 'ESCALATE');
  assert.equal(changed.code, 1);
  assert.match(changed.out, /no right answers recorded/);
  assert.doesNotMatch(changed.out, /100\.0%/);
  assert.equal(diff(base, base).verdict, 'ESCALATE', 'nothing changed, but nobody can say whether it was right');
  assert.equal(diff(base, base, '--policy', file({ requireRightAnswers: false })).verdict, 'SHIP');
});

test('a case that got worse counts as worse, also when a broken rule is why', () => {
  const base = lines(rows(20, (i) => (i < 2 ? { label: i ? 'BLOCK' : 'APPROVE', expected: 'BLOCK', event: { amountUsd: 5000 } } : {})));
  const cand = lines(rows(20, (i) => (i < 2 ? { label: i ? 'APPROVE' : 'BLOCK', event: undefined } : {})));
  const r = diff(base, cand, '--rules', file([BIG]), '--policy', file({ maxInvariantViolations: 5, maxRegressions: 0 }));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Cases that got worse: got 1/);
});

test('a version cannot report itself free of broken rules', () => {
  const replay = runShadowReplay({
    events: [{ id: 'a', expected: 'APPROVE', amountUsd: 5000 }],
    baselineRunner: () => ({ label: 'APPROVE' }),
    candidateRunner: () => ({ label: 'APPROVE', violations: [] }),
    invariants: [compileRule(BIG)],
  });
  assert.equal(evaluateGate(replay).verdict, 'HOLD');
});

test('speed and cost that were not recorded are never 0', () => {
  const none = lines(rows(20, (i) => ({ ...risky(i), latencyMs: undefined, costUsd: undefined })));
  assert.equal(diff(none, none, '--policy', file({ maxP95LatencyMs: 100 })).verdict, 'HOLD', 'the policy asks for it');
  assert.equal(diff(BASE, none).verdict, 'ESCALATE', 'today has it, the new version does not');
  const quiet = diff(none, none);
  assert.equal(quiet.verdict, 'SHIP');
  assert.match(quiet.out, /Not checked:[\s\S]*Speed[\s\S]*Cost/);
  assert.doesNotMatch(quiet.out, /less than|saved/);
  const gaps = diff(BASE, lines(rows(20, (i) => ({ ...risky(i), ...(i === 3 ? { latencyMs: undefined } : {}) }))));
  assert.equal(gaps.verdict, 'HOLD', 'the case without a time may be the one that ran out of it');
});

test('numbers written as text are read, nonsense stops the run', () => {
  assert.equal(diff(BASE, lines(rows(20, (i) => ({ ...risky(i), latencyMs: '9000' }))), '--policy', file({ maxP95LatencyMs: 250 })).verdict, 'HOLD');
  assert.equal(diff(BASE, lines(rows(20, (i) => ({ ...risky(i), latencyMs: 'fast' })))).code, 2);
  assert.equal(diff(BASE, lines(rows(20, (i) => ({ ...risky(i), confidence: 95 })))).code, 2);
});

test('a case that is there twice stops the run', () => {
  const r = diff(BASE, lines([...rows(20, risky), rows(1)[0]]));
  assert.equal(r.code, 2);
  assert.match(r.out, /twice/);
});

test('mistyped options, settings and rules stop the run', () => {
  for (const [more, says] of [
    [['--policy', file({ maxP95Latency: 1 })], /unknown setting "maxP95Latency"/],
    [['--policy', file({ maxRegressions: '0' })], /must be a number/],
    [['--rules', file([{ ...BIG, whenLabel: undefined, whenLable: 'APPROVE' }])], /unknown setting "whenLable"/],
    [['--rules', file([{ ...BIG, all: [{ field: 'amountUsd', op: '=>', value: 1 }] }])], /unsupported rule operator/],
    [['--rules', file([{ ...BIG, all: [{ feild: 'amountUsd', op: '>=', value: 1 }] }])], /unknown setting "feild"/],
    [['--fixture', 'x.jsonl'], /not an option/],
    [['--rules'], /needs a value/],
  ]) {
    const r = diff(BASE, BASE, ...more);
    assert.equal(r.code, 2, more.join(' '));
    assert.match(r.out, says);
  }
  assert.equal(cli(['check', '--mode', 'regresed']).code, 2);
  assert.equal(cli(['check', '--scenario', 'constructor']).code, 2);
});

// --- corrections ---

test('a correction can be locked on your own data, holds the next version, and can be taken back', () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const lock = (...a) => cli(['override', '--baseline', BASE, '--id', 'e9', ...a], home);
  assert.match(lock('--expect', 'BLCK').out, /not an answer used in this data/);
  assert.equal(lock('--expect', 'BLOCK').code, 0);
  const run = () => cli(['diff', '--baseline', BASE, '--candidate', BASE], home);
  const held = run();
  assert.equal(held.verdict, 'HOLD');
  assert.match(held.out, /1 human corrections checked, 1 broken/);
  assert.equal(cli(['override', '--remove', '--id', 'e9'], home).code, 0);
  assert.equal(run().verdict, 'SHIP');
  assert.equal(lock('--expect', 'REVIEW', '--new-label').code, 0);
});

test('a corrections file that is missing, or has none for this data, stops the run', () => {
  const fx = (scenario) => lines([{ id: 'e0', scenario, expectedDecision: 'REVIEW', event: {} }]);
  assert.equal(diff(BASE, BASE, '--fixtures', fx('jsonl-diff')).verdict, 'HOLD');
  assert.equal(diff(BASE, BASE, '--fixtures', path.join(dir, 'typo.jsonl')).code, 2);
  const other = diff(BASE, BASE, '--fixtures', fx('fraud'));
  assert.equal(other.code, 2);
  assert.match(other.out, /only for: fraud/);
});

test('a corrected case that left the recording still has to be right, and does not lift the accuracy', () => {
  const fx = lines([{ id: 'old', scenario: 'jsonl-diff', expectedDecision: 'BLOCK', event: {} }]);
  const answers = (label) => lines([...rows(20, risky), { id: 'old', label, latencyMs: 1, costUsd: 0, confidence: 0.9 }]);
  const right = diff(BASE, answers('BLOCK'), '--fixtures', fx);
  assert.equal(right.verdict, 'SHIP');
  assert.match(right.out, /100\.0% -> 100\.0%/);
  assert.equal(diff(BASE, answers('APPROVE'), '--fixtures', fx).verdict, 'HOLD');
  assert.equal(diff(BASE, BASE, '--fixtures', fx).verdict, 'HOLD', 'not answered at all');
});

test('the corrections file is not ignored by Git', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /fixtures|overrides/);
});

// --- must ship ---

test('a better version is not held for being as sure as today', () => {
  const wrong = (count, more) => lines(rows(200, (i) => ({ ...(i < count ? { label: 'BLOCK' } : {}), ...more })));
  assert.equal(diff(wrong(40), wrong(24)).verdict, 'SHIP');
  assert.equal(diff(wrong(40, { confidence: undefined }), wrong(24, { confidence: undefined })).verdict, 'SHIP');
  assert.equal(diff(wrong(40), wrong(24), '--policy', file({ maxOverconfidentErrorRate: 0.1 })).verdict, 'HOLD', 'a limit somebody set counts');
  const sure = diff(wrong(40, { confidence: 0.5 }), wrong(40, { confidence: 0.95 }));
  assert.equal(sure.verdict, 'HOLD', 'sure and wrong more often than today');
});

test('a missing field only counts when it decides the rule', () => {
  const broken = (rule, event) => !compileRule({ code: 'R', whenLabel: 'APPROVE', ...rule })(event, { label: 'APPROVE' }).ok;
  const both = { all: [{ field: 'amount', op: '>=', value: 1500 }, { field: 'speed', op: '>=', value: 4 }] };
  assert.equal(broken(both, { amount: 50 }), false);
  assert.equal(broken(both, { amount: 2000 }), true);
  assert.equal(broken({ ...both, failClosed: false }, { amount: 2000 }), false);
  const either = { any: [{ field: 'a', op: 'truthy' }, { field: 'b', op: 'truthy' }] };
  assert.equal(broken(either, { a: true }), true);
  assert.equal(broken(either, { a: false }), true);
  assert.equal(broken(either, { a: false, b: false }), false);
  assert.equal(broken({ all: [{ field: 'n', op: '==', value: 5 }] }, { n: '5' }), true);
});

test('a soft rule asks for a person instead of holding', () => {
  assert.equal(diff(BASE, BASE, '--rules', file([{ ...BIG, severity: 'soft', all: [{ field: 'amountUsd', op: '>=', value: 1 }] }])).verdict, 'ESCALATE');
});

test('answers can be true, false or a number', () => {
  const yesNo = lines([{ id: 1, label: false, expected: false }, { id: 2, label: 0, expected: 0 }]);
  assert.equal(diff(yesNo, yesNo).verdict, 'SHIP');
});

// --- report and page ---

test('nothing in a data file can run as code in the report', () => {
  const bad = '<img src=x onerror=alert(1)>';
  const events = [{ id: `a'"${bad}`, summary: bad, expected: bad }];
  const answer = () => ({ label: bad, latencyMs: bad, costUsd: bad, confidence: bad, tierUsed: bad, reason: bad, trail: [{ tier: bad, label: bad }] });
  const replay = runShadowReplay({ scenario: bad, events, baselineRunner: answer, candidateRunner: answer });
  for (const interactive of [true, false]) {
    const html = renderTriageHtml({ scenarioMeta: { title: bad, reference: bad, source: { baseline: bad, candidate: bad } }, replay, gate: evaluateGate(replay), notes: [bad], labels: [bad], candidateMode: bad, interactive });
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /Content-Security-Policy/);
  }
});

test('the page saves only for itself, only known answers, and can take one back', async () => {
  const home = fs.mkdtempSync(path.join(dir, 'page-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [CLI, 'ui', '--port', String(port), '--fixtures', 'fixtures/overrides.jsonl'], { cwd: home });
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on('data', (d) => String(d).includes('http://') && resolve());
      server.once('exit', () => reject(new Error('the page did not start')));
    });
    const at = `http://127.0.0.1:${port}`;
    const send = async (body, headers = {}) =>
      (await fetch(`${at}/api/override`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: at, ...headers }, body: JSON.stringify({ scenario: 'fraud-radar', id: 'tx-101', ...body }) })).status;
    const stored = () => (fs.existsSync(path.join(home, 'fixtures/overrides.jsonl')) ? fs.readFileSync(path.join(home, 'fixtures/overrides.jsonl'), 'utf8').trim() : '');
    assert.equal(await send({ expectedDecision: 'BLOCK' }, { Origin: 'https://elsewhere.example' }), 403);
    assert.equal(await send({ expectedDecision: 'BLOCK' }, { 'Content-Type': 'text/plain' }), 415);
    assert.equal(await send({ expectedDecision: 'APROVE' }), 400);
    assert.equal(stored(), '');
    assert.equal(await send({ expectedDecision: 'BLOCK' }), 200);
    assert.match(stored(), /"expectedDecision":"BLOCK"/);
    assert.equal(await send({ remove: true }), 200);
    assert.equal(stored(), '');
  } finally {
    // Windows deletes no folder that a program still works in, so wait until it has stopped.
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
  }
});
