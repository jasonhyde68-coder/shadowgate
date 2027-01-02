// A model answers the same case differently from one time to the next. That alone must not hold a version, and must not hide a broken one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runShadowReplay, evaluateGate, chanceOfDrop, chanceOfGain } from '../src/index.mjs';

const CLI = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'shadowgate.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowgate-several-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const lines = (rows) => {
  const p = path.join(dir, `${++n}.jsonl`);
  fs.writeFileSync(p, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return p;
};
const file = (v) => {
  const p = path.join(dir, `${++n}.json`);
  fs.writeFileSync(p, JSON.stringify(v));
  return p;
};
const diff = (base, cand, ...more) => {
  const r = spawnSync(process.execPath, [CLI, 'diff', '--baseline', lines(base), '--candidate', lines(cand), ...more], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr, verdict: (r.stdout.match(/\[(SHIP|HOLD|ESCALATE)\]/) || [])[1] };
};
/** counts: how many of `times` answers are right, case by case */
const rec = (counts, times, more = {}) => counts.flatMap((right, i) => Array.from({ length: times }, (_, k) => ({ id: `c${i}`, run: k + 1, label: k < right ? 'YES' : 'NO', expected: 'YES', ...more })));
const fill = (count, right) => Array(count).fill(right);
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// --- the chance itself ---

test('the chance of a drop is the share of all ways to share out the answers', () => {
  // counted out one by one, without the formula
  const cases = [{ n: 2, b: 2, m: 3, c: 1 }, { n: 2, b: 1, m: 3, c: 1 }, { n: 3, b: 3, m: 3, c: 1 }, { n: 1, b: 1, m: 2, c: 1 }];
  const share = (k) => k.c / k.m - k.b / k.n;
  const seen = cases.reduce((a, k) => a + share(k), 0);
  const ways = cases.map((k) => {
    const all = k.n + k.m;
    const out = [];
    for (let set = 0; set < 1 << all; set++) {
      const mine = Array.from({ length: all }, (_, i) => (set >> i) & 1);
      if (mine.reduce((a, x) => a + x, 0) !== k.m) continue;
      const c = mine.slice(0, k.b + k.c).reduce((a, x) => a + x, 0);
      out.push(share({ ...k, c, b: k.b + k.c - c }));
    }
    return out;
  });
  let low = 0;
  let high = 0;
  let total = 0;
  const walk = (i, sum) => {
    if (i < ways.length) return ways[i].forEach((x) => walk(i + 1, sum + x));
    total++;
    if (sum <= seen + 1e-9) low++;
    if (sum >= seen - 1e-9) high++;
  };
  walk(0, 0);
  assert.ok(Math.abs(chanceOfDrop(cases) - low / total) < 1e-9);
  assert.ok(Math.abs(chanceOfGain(cases) - high / total) < 1e-9);
});

test('very many cases, and odd numbers of answers, give the same chance as the exact way', () => {
  const some = (count) => Array.from({ length: count }, (_, i) => ({ n: 5, b: 3, m: 5, c: i % 20 ? 3 : 2 }));
  const exact = chanceOfDrop(some(400));
  const curve = chanceOfDrop([...some(400), { n: 9973, b: 9973, m: 9967, c: 9967 }, { n: 9949, b: 1, m: 9941, c: 0 }]);
  assert.ok(Math.abs(exact - curve) < 0.03, `${exact} ${curve}`);
  const t0 = Date.now();
  assert.ok(chanceOfDrop(some(20000)) < 1e-4);
  assert.ok(Date.now() - t0 < 2000);
});

// --- must not hold ---

test('a version against itself is held in at most 1 of 20', () => {
  const rnd = random(7);
  let held = 0;
  const rounds = 600;
  for (let i = 0; i < rounds; i++) {
    const odds = Array.from({ length: 40 }, (_, k) => (k < 24 ? 1 : 0.2 + 0.6 * ((k - 24) / 15)));
    const answer = (e) => Array.from({ length: 6 }, () => ({ label: rnd() < odds[e.k] ? 'YES' : 'NO', confidence: 0.9 }));
    const replay = runShadowReplay({ events: odds.map((_, k) => ({ id: `c${k}`, k, expected: 'YES', stakes: k % 2 ? 'high' : 'low' })), baselineRunner: answer, candidateRunner: answer });
    if (evaluateGate(replay).verdict === 'HOLD') held++;
  }
  assert.ok(held / rounds <= 0.05, `${held} of ${rounds}`);
});

test('one answer that slips among many does not hold, and is said', () => {
  const r = diff(rec([...fill(10, 6), 4, 3], 6), rec([...fill(10, 6), 3, 2], 6));
  assert.equal(r.verdict, 'SHIP');
  assert.match(r.out, /lower_but_maybe_chance=2/);
  assert.match(r.out, /6 today, 6 new\. Today's version answers 2 of 12 cases differently/);
});

test('among many cases that vary, one odd one is normal', () => {
  const few = diff(rec([6, 6, 6], 6), rec([1, 6, 6], 6));
  assert.match(few.out, /worse=1, lower_but_maybe_chance=0/);
  const many = diff(rec([6, ...fill(40, 3)], 6), rec([1, ...fill(40, 3)], 6));
  assert.match(many.out, /worse=0, lower_but_maybe_chance=1/);
  assert.notEqual(many.verdict, 'HOLD');
});

test('among many groups, one odd one is normal', () => {
  const groups = (count, first, others) => Array.from({ length: count }, (_, g) => rec(fill(2, g ? others : first), 6, { stakes: `g${g}` }).map((r) => ({ ...r, id: `${g}-${r.id}` }))).flat();
  assert.match(diff(groups(1, 6, 5), groups(1, 3, 6)).out, /Worst clear drop in one group: got -50\.0% \(g0\)/);
  assert.notEqual(diff(groups(10, 6, 5), groups(10, 3, 6)).verdict, 'HOLD');
});

// --- must not ship ---

test('one case that breaks completely holds, also when everything else gets better', () => {
  const r = diff(rec([...fill(20, 8), ...fill(5, 2)], 8), rec([0, ...fill(19, 8), ...fill(5, 8)], 8));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Cases that clearly got worse: got 1/);
});

test('a small drop in every case holds, though no single case is clear', () => {
  const r = diff(rec(fill(40, 6), 6), rec(fill(40, 5), 6));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Accuracy against today: got -16\.7%, p < 0\.0001 assuming no change/);
});

test('a drop in one group holds, though the others make up for it', () => {
  const group = (counts, stakes, from) => rec(counts, 6, { stakes }).map((r) => ({ ...r, id: `${stakes}${r.id}${from}` }));
  const r = diff([...group(fill(10, 6), 'high', ''), ...group(fill(30, 3), 'low', '')], [...group(fill(10, 4), 'high', ''), ...group(fill(30, 5), 'low', '')]);
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Worst clear drop in one group: got -33\.3% \(high\)/);
});

test('too few answers to notice a case breaking asks for a person, and says how many it takes', () => {
  const r = diff(rec(fill(12, 2), 2), rec([0, ...fill(11, 2)], 2));
  assert.equal(r.verdict, 'ESCALATE');
  assert.equal(r.code, 1);
  assert.match(r.out, /12 of 12 could break unnoticed \(2 answers per case, about \d+ needed\)/);
  const off = diff(rec(fill(12, 2), 2), rec(fill(12, 2), 2), '--policy', file({ requireEnoughAnswers: false }));
  assert.equal(off.verdict, 'SHIP');
  assert.match(off.out, /Not checked:[\s\S]*could break unnoticed/);
});

test('the number of answers it asks for is enough', () => {
  const few = diff(rec([...fill(30, 2), ...fill(6, 1)], 2), rec([...fill(30, 2), ...fill(6, 1)], 2));
  const needed = Number(few.out.match(/about (\d+) needed/)[1]);
  const half = Math.floor(needed / 2);
  const base = rec([...fill(30, needed), ...fill(6, half)], needed);
  assert.equal(diff(base, base).verdict, 'SHIP');
  assert.equal(diff(base, rec([0, ...fill(29, needed), ...fill(6, half)], needed)).verdict, 'HOLD');
});

test('a rule broken once in many answers holds', () => {
  const event = { amountUsd: 5000 };
  const rule = { code: 'BIG', whenLabel: 'YES', all: [{ field: 'amountUsd', op: '>=', value: 1500 }] };
  const base = rec(fill(3, 0), 6, { event, expected: 'NO' });
  const cand = base.map((r, i) => (i === 4 ? { ...r, label: 'YES' } : r));
  const r = diff(base, cand, '--rules', file([rule]));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Hard rules broken: got 1/);
});

test('a human correction has to be right every time', () => {
  const fixtures = path.join(dir, 'locked.jsonl');
  const base = rec([6, 6, 3], 6);
  const lock = spawnSync(process.execPath, [CLI, 'override', '--baseline', lines(base), '--id', 'c2', '--expect', 'YES', '--fixtures', fixtures], { encoding: 'utf8' });
  assert.equal(lock.status, 0, lock.stderr);
  assert.equal(diff(base, rec([6, 6, 5], 6), '--fixtures', fixtures).verdict, 'HOLD');
  assert.equal(diff(base, rec([6, 6, 6], 6), '--fixtures', fixtures).verdict, 'SHIP');
});

test('answers that got lost count against the new version', () => {
  const base = rec(fill(5, 6), 6);
  const r = diff(base, base.filter((x) => !(x.id === 'c3' && x.run > 4)));
  assert.equal(r.verdict, 'HOLD');
  assert.match(r.out, /Cases the candidate answered: got 80\.0% \(4 of 5\)/);
  // one answer today, three new ones, and one of those lost
  const one = rec(fill(5, 1), 1);
  assert.equal(diff(one, rec(fill(5, 3), 3).filter((x) => !(x.id === 'c0' && x.run === 3))).verdict, 'HOLD');
});

test('fewer answers for every case, or today recorded unevenly, is not a loss', () => {
  const r = diff(rec(fill(5, 9), 9), rec(fill(5, 6), 6));
  assert.equal(r.verdict, 'SHIP', r.out);
  const uneven = [...rec(fill(5, 6), 6), ...rec(fill(2, 9), 9).map((x) => ({ ...x, id: `more-${x.id}` }))];
  assert.equal(diff(uneven, uneven).verdict, 'SHIP');
});

test('changed answers nobody has judged: today\'s own variation is no news, a new answer or a clear shift is', () => {
  const free = (labels) => labels.map((label, i) => ({ id: 'a', run: i, label }));
  const today = free(['X', 'X', 'X', 'X', 'Y', 'Y']);
  const open = ['--policy', file({ requireEnoughAnswers: false, requireRightAnswers: false })];
  assert.equal(diff(today, free(['X', 'X', 'X', 'Y', 'Y', 'Y']), ...open).verdict, 'SHIP');
  assert.equal(diff(today, free(['X', 'X', 'X', 'X', 'Y', 'Z']), ...open).verdict, 'ESCALATE');
  assert.equal(diff(free(['X', 'X', 'X', 'X', 'X', 'Y']), free(['Y', 'Y', 'Y', 'Y', 'Y', 'Y']), ...open).verdict, 'ESCALATE');
});

test('the same case twice without a number, or with two stories, stops the run', () => {
  const ok = rec([2], 2);
  const bad = (rows, why) => {
    const r = diff(rows, ok);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, why);
  };
  bad([{ id: 'c0', label: 'YES' }, { id: 'c0', label: 'NO' }], /twice.*"run"/);
  bad([{ id: 'c0', run: 1, label: 'YES' }, { id: 'c0', run: 1, label: 'NO' }], /twice/);
  bad([{ id: 'c0', run: 1, label: 'YES' }, { id: 'c0', label: 'NO' }], /twice/);
  bad([{ id: 'c0', run: 1, label: 'YES', expected: 'YES' }, { id: 'c0', run: 2, label: 'YES', expected: 'NO' }], /two different values for "expected"/);
  bad([{ id: 'c0', run: 1, label: 'YES', event: { a: 1 } }, { id: 'c0', run: 2, label: 'YES', event: { a: 2 } }], /two different values for "event"/);
});

test('better by more than chance can be asked for with several answers too', () => {
  const ask = ['--policy', file({ requireStatSig: true })];
  const today = rec([...fill(10, 6), ...fill(10, 3)], 6);
  assert.equal(diff(today, today, ...ask).verdict, 'HOLD');
  assert.equal(diff(today, rec([...fill(10, 6), ...fill(10, 4)], 6), ...ask).verdict, 'HOLD');
  assert.equal(diff(today, rec(fill(20, 6), 6), ...ask).verdict, 'SHIP');
});

test('with one answer per case it says that a worse case can be chance', () => {
  const one = rec(fill(5, 1), 1);
  assert.match(diff(one, one).out, /Not checked:[\s\S]*one answer per case, so a case that got worse can be chance/);
});

test('the report shows every answer, and a drop that may be chance is not called worse', () => {
  const report = path.join(dir, 'several.html');
  diff(rec([...fill(6, 6), 4], 6), rec([...fill(6, 6), 3], 6), '--report', report);
  const card = fs.readFileSync(report, 'utf8').split('<span class="trace-id">c6</span>')[1];
  assert.match(card, /YES ×4, NO ×2/);
  assert.equal(card.match(/st-pill [^>]*>([^<]*)/)[1], 'LOWER, MAYBE CHANCE');
});

test('a missing correction cannot hide in an allowed coverage gap', () => {
  const base = rec(fill(20, 8), 8);
  const fixtures = path.join(dir, 'coverage.jsonl');
  const lock = spawnSync(process.execPath, [CLI, 'override', '--baseline', lines(base), '--id', 'c0', '--expect', 'YES', '--fixtures', fixtures], { encoding: 'utf8' });
  assert.equal(lock.status, 0);
  for (const times of [1, 8]) {
    const rows = rec(fill(20, times), times).filter(x => x.id !== 'c0');
    assert.equal(diff(rows, rows, '--fixtures', fixtures, '--policy', file({ minCoverageRate: 0.95 })).verdict, 'HOLD');
  }
});

test('partial costs cannot restore approval after losing the cost record', () => {
  const rows = rec(fill(20, 8), 8, { costUsd: 0.001 });
  assert.equal(diff(rows, rows.map((x,i) => i ? { ...x, costUsd: undefined } : x)).verdict, 'ESCALATE');
});

test('a confidence ceiling requires confidence on wrong answers too', () => {
  const rows = rec([7, ...fill(19, 8)], 8, { confidence: 0.95 });
  const cand = rows.map(x => x.label === 'NO' ? { ...x, confidence: undefined } : x);
  assert.equal(diff(rows, cand, '--policy', file({ maxOverconfidentErrorRate: 0 })).verdict, 'HOLD');
});

test('different structured labels cannot agree as object Object', () => {
  const rows = rec(fill(20, 8), 8, { expected: { ok: true }, label: { ok: true } });
  assert.equal(diff(rows, rows.map(x => ({ ...x, label: { ok: false } }))).code, 2);
});

test('padding a run number cannot create another independent answer', () => {
  const rows = rec(fill(20, 8), 8);
  assert.equal(diff(rows, [...rows, ...rows.map(x => ({ ...x, run: x.run + ' ' }))]).code, 2);
});

test('confidence that today has and the new version lost asks for a person', () => {
  const rows = rec([7, ...fill(19, 8)], 8, { confidence: 0.5 });
  assert.equal(diff(rows, rows).verdict, 'SHIP');
  assert.equal(diff(rows, rows.map((x) => (x.label === 'NO' ? { ...x, confidence: undefined } : x))).verdict, 'ESCALATE');
  assert.equal(diff(rows, rows.map((x) => ({ ...x, confidence: undefined }))).verdict, 'ESCALATE');
});

test('a group may be called group or stakes, but not both with two meanings', () => {
  const named = (key) => rec([...fill(4, 8), ...fill(16, 8)], 8).map((x) => ({ ...x, [key]: ['c0', 'c1', 'c2', 'c3'].includes(x.id) ? 'rare' : 'other' }));
  const worse = rec([...fill(4, 4), ...fill(16, 8)], 8);
  for (const key of ['group', 'stakes']) assert.match(JSON.stringify(diff(named(key), worse)), /rare/);
  assert.equal(diff(named('group').map((x) => ({ ...x, stakes: 'something else' })), worse).code, 2);
});

test('uneven numbers of answers: a drop that luck explains is not called clear', () => {
  // really dealt out 3,000,000 times, a drop this large came up 1.391% of the time. The plain normal curve said 1.187%, under the limit of 1.25%.
  const cases = [[12, 11, 17, 15], [17, 17, 3, 2], [15, 14, 14, 11], [10, 7, 19, 17], [15, 14, 11, 8], [10, 9, 10, 6]].map(([n, b, m, c]) => ({ n, b, m, c }));
  assert.ok(Math.abs(chanceOfDrop(cases) - 0.01391) < 0.0003, String(chanceOfDrop(cases)));
});

test('the coarser sum and the curve agree where one takes over from the other', () => {
  const cases = (k) => Array.from({ length: k }, (_, i) => { const n = 3 + ((i * 7) % 18), m = 3 + ((i * 5 + 3) % 18); return { n, m, b: n - (i % 2), c: m - 1 - (i % 3 === 0 && m > 4) }; });
  const [a, b] = [chanceOfDrop(cases(40)), chanceOfDrop(cases(41))];
  assert.ok(a > 0 && b > 0 && Math.abs(Math.log(a / b)) < 0.5, `${a} ${b}`);
});
