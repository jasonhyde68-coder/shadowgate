// The report opens with the verdict in plain words, then the questions behind it, then the checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowgate-top-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (rows) => {
  const p = path.join(dir, `${++n}.jsonl`);
  fs.writeFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n'));
  return p;
};
const often = (id, right, more = {}) => Array.from({ length: 8 }, (_, k) => ({ id, run: k + 1, label: k < right ? 'OK' : 'NO', expected: 'OK', ...more }));
const names = (count) => Array.from({ length: count }, (_, i) => `q${i}`);
function look(base, cand, policy) {
  const report = path.join(dir, `${++n}.html`);
  const args = ['bin/shadowgate.mjs', 'diff', '--baseline', typeof base === 'string' ? base : file(base), '--candidate', typeof cand === 'string' ? cand : file(cand), '--report', report];
  if (policy) { const p = path.join(dir, `${++n}.json`); fs.writeFileSync(p, JSON.stringify(policy)); args.push('--policy', p); }
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  assert.notEqual(r.status, 2, r.stderr);
  const html = fs.readFileSync(report, 'utf8').split('</style>')[1];
  const text = (s) => s.replace(/<[^>]+>/g, '').replaceAll('&#39;', "'").trim();
  const [above, below = ''] = html.split('<h2>What was checked</h2>');
  return { out: r.stdout, above, below, title: text(html.match(/<h1>(.*?)<\/h1>/s)[1]), also: [...html.matchAll(/<p class="also">(.*?)<\/p>/gs)].map((m) => text(m[1])), first: [...above.matchAll(/class="trace-id">([^<]*)/g)].map((m) => m[1]), rest: [...below.matchAll(/class="trace-id">([^<]*)/g)].map((m) => m[1]) };
}

test('the example: the verdict in words, the two questions behind it, and the other 18 below the checks', () => {
  const r = look('examples/model-swap/today.jsonl', 'examples/model-swap/new-model.jsonl');
  assert.equal(r.title, 'HOLD: two questions clearly got worse');
  assert.deepEqual(r.also, ["The group “things it can't see” clearly dropped, from 96.9% to 53.1% right.", 'Three more questions scored lower, but that can be chance.']);
  assert.deepEqual(r.first, ['radishes-right-now', 'garlic-rotting']);
  assert.match(r.above, /Right 7 of 8 today, 0 of 8 now/);
  assert.match(r.below, /The other 18 questions/);
  assert.equal(r.rest.length, 18);
});

test('SHIP says what it does not know', () => {
  const r = look('examples/model-swap/today.jsonl', 'examples/model-swap/today-again.jsonl');
  assert.equal(r.title, 'SHIP: everything that could be checked has passed');
  assert.deepEqual(r.also, ['Three questions scored lower, but that can be chance.', 'Three checks could not be made, see below.']);
  assert.deepEqual(r.first, []);
});

test('SHIP after asking each question once says so', () => {
  const once = names(5).map((id) => ({ id, label: 'OK', expected: 'OK' }));
  assert.match(look(once, once).also[0], /asked only once/);
});

test('what got worse but stays within a limit is shown with SHIP too', () => {
  // the others got better, so the whole did not drop
  const r = look(names(20).flatMap((id, i) => often(id, i ? 7 : 8)), names(20).flatMap((id, i) => often(id, i ? 8 : 0)), { maxRegressions: 1 });
  assert.equal(r.title, 'SHIP: everything that could be checked has passed');
  assert.match(r.above, /Within your limits, but worth a look/);
  assert.deepEqual(r.first, ['q0']);
});

test('the heaviest reason comes first, and a question without an answer is not also called worse', () => {
  const base = names(30).flatMap((id) => often(id, 8));
  const cand = names(30).flatMap((id, i) => (i === 20 ? [] : often(id, i < 13 ? 0 : 8)));
  const r = look(base, cand);
  assert.equal(r.title, 'HOLD: 13 questions clearly got worse');
  assert.equal(r.also[0], 'One question is missing answers.');
  assert.match(r.out, /worse=13, .*missing=1,/);
  assert.equal(r.first.length, 10);
  assert.equal(r.first.length + r.rest.length, 30);
  assert.deepEqual(r.rest.slice(0, 4), ['q10', 'q11', 'q12', 'q20'], 'the rest starts with what did not fit above');
});

test('a question that broke stays broken when one of its answers is missing', () => {
  const base = names(20).flatMap((id) => often(id, 8));
  const cand = names(20).flatMap((id, i) => often(id, i ? 8 : 0).slice(i ? 0 : 1));
  const r = look(base, cand, { minCoverageRate: 0.5, maxSliceAccuracyDrop: 0.5 });
  assert.equal(r.title, 'HOLD: one question clearly got worse');
  assert.match(r.out, /q0: right 8 of 8 today, 0 of 8 now, 1 of 8 answers missing/);
});

test('a number that is missing is not called slow or expensive', () => {
  const rows = (more) => names(20).flatMap((id) => often(id, 8, more));
  assert.equal(look(rows({ latencyMs: 100 }), rows({ latencyMs: 9000 })).title, 'ESCALATE: it is much slower than today');
  assert.equal(look(rows({ costUsd: 0.001 }), rows({ costUsd: 3 })).title, 'ESCALATE: it costs much more than today');
  assert.equal(look(rows({ latencyMs: 100 }), rows({ latencyMs: 9000 }), { maxP95LatencyMs: 250 }).title, 'HOLD: it is too slow');
  assert.equal(look(rows({ costUsd: 0.001 }), rows({ costUsd: 3 }), { maxCostPer1kUsd: 5 }).title, 'HOLD: it costs too much');
  assert.equal(look(rows({ latencyMs: 100 }), rows({})).title, 'ESCALATE: its speed was not recorded for every answer');
  assert.equal(look(rows({ costUsd: 0.001 }), rows({})).title, 'ESCALATE: its cost was not recorded for every answer');
});

test('a person is asked in words', () => {
  const few = names(12).flatMap((id) => often(id, 8).slice(0, 3));
  assert.deepEqual([look(few, few).title, look(few, few).also[0]], ['ESCALATE: with this few answers, a question could break completely without being noticed', 'A person has to look at this before it goes out.']);
  const open = (label) => names(3).map((id, i) => ({ id, label: i ? 'same' : label }));
  const r = look(open('old'), open('new'));
  assert.equal(r.title, 'ESCALATE: one answer changed, and nobody has judged it');
  assert.deepEqual(r.first, ['q0']);
});

test('coverage tolerance cannot erase a clear loss of a previously reliable case', () => {
  const base = names(20).flatMap((id,i) => often(id,i ? 7 : 8));
  const cand = names(20).slice(1).flatMap(id => often(id,8));
  const r = look(base,cand,{minCoverageRate:0.95});
  assert.equal(r.title,'HOLD: one question that went well today got no answer');
  assert.deepEqual(r.first,['q0']);
  assert.match(look(base,cand,{minCoverageRate:0.95,maxRegressions:1}).title,/^SHIP/);
});

test('a group drop points to the lower scoring cases without calling them individual failures', () => {
  const rows = after => names(20).flatMap((id,i) => often(id,i<4 ? (after?4:8) : (after?8:7),{group:i<4?'critical':'other'}));
  const r = look(rows(false),rows(true));
  assert.match(r.title,/critical/);
  assert.match(r.out,/Look at:\s+- q0: scored lower: right 8 of 8 today, 4 of 8 now/);
  assert.deepEqual(r.first,names(4));
  assert.equal(new Set([...r.first,...r.rest]).size,20);
});

test('a unit cost breach points to the expensive case', () => {
  const base = names(20).flatMap(id => often(id,8,{costUsd:0.001}));
  const r = look(base,base.map((x,i) => i===120 ? {...x,costUsd:0.08} : x),{maxUnitCostUsd:0.05});
  assert.match(r.title,/costs too much/);
  assert.deepEqual(r.first,['q15']);
});

test('limited samples do not promise certainty or claim nothing is broken', () => {
  const few = names(12).flatMap(id => often(id,8).slice(0,3));
  const r = look(few,few);
  assert.doesNotMatch(r.title,/to be sure/);
  assert.doesNotMatch(r.above,/Nothing is broken/);
});

test('a confidence failure describes the joint rate and identifies the affected case', () => {
  const rows = often('wrong',0,{confidence:0.98});
  const r = look(rows,rows,{maxOverconfidentErrorRate:0});
  assert.match(r.title,/wrong and sure at the same time/);
  assert.deepEqual(r.first,['wrong']);
});

test('slow and unmeasured cases appear ahead of the checks', () => {
  const base = names(20).flatMap(id => often(id,8,{latencyMs:1,costUsd:0.001}));
  for (const change of [{latencyMs:9000},{latencyMs:undefined},{costUsd:undefined},{costUsd:0.04}]) {
    const r = look(base,base.map((x,i) => i>=128 ? {...x,...change} : x));
    assert.deepEqual(r.first,names(20).slice(16));
  }
});

test('what was answered is shown, wrong answers first, and maybe-chance questions lead the rest', () => {
  const say = (rows, right, wrong) => rows.map((r) => ({ ...r, question: 'Is ' + r.id + ' fine?', answer: r.label === 'OK' ? right : wrong + (r.run > 6 ? ' Twice.' : '') }));
  const base = names(6).flatMap((id) => often(id, 8));
  const cand = names(6).flatMap((id, i) => often(id, i === 0 ? 2 : i === 5 ? 6 : 8));
  const r = look(say(base, 'I cannot see that.', ''), say(cand, 'I cannot see that.', 'It looks healthy.'));
  assert.deepEqual(r.first, ['q0']);
  assert.match(r.above, /Is q0 fine\?/);
  const now = r.above.split('New version')[1];
  assert.ok(now.indexOf('It looks healthy.') < now.indexOf('I cannot see that.'), 'wrong ones first');
  assert.equal(now.split('It looks healthy.').length, 3, 'each different answer once');
  assert.equal(r.rest[0], 'q5');
  assert.ok(r.also.includes('One more question scored lower, but that can be chance.'), r.also.join(' | '));
});

test('without groups there is no talk of a group', () => {
  const r = look(names(4).flatMap((id) => often(id, 8)), names(4).flatMap((id, i) => often(id, i ? 8 : 0)));
  assert.deepEqual(r.also, ['The overall score clearly dropped, from 100.0% to 75.0% right.']);
});
