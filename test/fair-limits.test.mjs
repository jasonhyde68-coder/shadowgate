// What an outside reviewer found on 1 January 2027: a file compared with itself must not be held for being slow or
// expensive, one answer per question must not be held for varying, and a drop that is not clear is not the same as no drop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runShadowReplay, evaluateGate, changeInterval, chanceOfDrop, chanceOfClumping } from '../src/index.mjs';
import { bestFit } from '../src/interval.mjs';
import { whyInWords } from '../src/words.mjs';
import { DROPS, line, shipsRow, onceRow } from '../benchmarks/measure-misses.mjs';

function numbers(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i));
/** today, now: for each question an answer or a list of answers */
function compare(today, now, policy, event = () => ({ expected: 'OK' })) {
  const replay = runShadowReplay({ events: today.map((_, i) => ({ id: i, ...event(i) })), baselineRunner: (e) => today[e.id], candidateRunner: (e) => now[e.id] });
  const gate = evaluateGate(replay, policy);
  return { replay, gate, verdict: gate.verdict, check: (id) => gate.checks.find((c) => c.id === id) };
}
const ok = (more) => ({ label: 'OK', ...more });
const bad = (more) => ({ label: 'NO', ...more });
const eight = (right) => list(8, (k) => (k < right ? ok() : bad()));

// --- speed and cost ---

test('a file compared with itself ships, however slow or expensive it is', () => {
  for (const more of [{ latencyMs: 1600 }, { latencyMs: 90000 }, { costUsd: 0.02 }, { costUsd: 3 }]) {
    for (const same of [list(20, () => ok(more)), list(20, () => list(8, () => ok(more)))]) assert.equal(compare(same, same).verdict, 'SHIP', JSON.stringify(more));
  }
});

test('more than twice as slow or as expensive as today asks for a person, a limit of your own holds', () => {
  for (const [key, ratio, limit] of [['latencyMs', 'maxLatencyRatio', 'maxP95LatencyMs'], ['costUsd', 'maxCostRatio', 'maxCostPer1kUsd']]) {
    const at = (v) => list(20, () => ok({ [key]: v }));
    assert.equal(compare(at(1000), at(1900)).verdict, 'SHIP');
    assert.equal(compare(at(1000), at(2100)).verdict, 'ESCALATE');
    assert.equal(compare(at(1000), at(2100), { [ratio]: 2 }).verdict, 'HOLD', 'somebody set it');
    assert.equal(compare(at(1000), at(2100), { [ratio]: null }).verdict, 'SHIP', 'somebody switched it off');
    assert.equal(compare(at(1000), at(1000), { [limit]: 500 }).verdict, 'HOLD', "a limit counts for today's version too");
  }
});

test('a slow answer behind the verdict is named, measured against today', () => {
  const now = list(20, (i) => ok({ latencyMs: i < 3 ? 9000 : 100 }));
  const r = compare(list(20, () => ok({ latencyMs: 100 })), now);
  assert.equal(r.verdict, 'ESCALATE');
  assert.equal(whyInWords(r.gate, r.replay).first, 'it is much slower than today');
  assert.match(r.check('p95_latency').actual, /9000 ms, today 100 ms/);
});

// --- nothing to measure ---

test('without a single right answer nobody can say SHIP', () => {
  const same = list(20, () => ok());
  const r = compare(same, same, {}, () => ({}));
  assert.equal(r.verdict, 'ESCALATE');
  assert.match(whyInWords(r.gate, r.replay).first, /nobody can say whether it got worse/);
  assert.equal(compare(same, same, { requireRightAnswers: false }, () => ({})).verdict, 'SHIP');
});

// --- one answer per question ---

test('one answer each, nothing changed: held in at most 1 of 20 comparisons, and a drop is never passed over', () => {
  const random = numbers(5);
  const roll = () => list(40, () => (random() < 0.9 ? ok() : bad()));
  const seen = { SHIP: 0, ESCALATE: 0, HOLD: 0 };
  for (let i = 0; i < 400; i++) {
    const r = compare(roll(), roll());
    seen[r.verdict]++;
    if (r.replay.counts.got_worse) assert.notEqual(r.verdict, 'SHIP');
  }
  assert.ok(seen.HOLD <= 20, JSON.stringify(seen));
  assert.ok(seen.ESCALATE > 300, JSON.stringify(seen));
});

test('one answer each: a drop that chance hardly explains holds, and so does a limit of your own', () => {
  const today = list(20, () => ok());
  const now = (lost) => list(20, (i) => (i < lost ? bad() : ok()));
  assert.equal(compare(today, now(8)).verdict, 'HOLD');
  const few = compare(today, now(3));
  assert.equal(few.verdict, 'ESCALATE');
  assert.match(few.check('baseline_regressions').actual, /^3, which can be chance \(p = 0\.13 assuming no change\)$/);
  assert.match(whyInWords(few.gate, few.replay).first, /^three questions got worse, which can be chance$/);
  assert.equal(compare(today, now(1), { maxRegressions: 0 }).verdict, 'HOLD');
});

test('one answer each: a group that clearly breaks holds, and is named before a larger drop that can be chance', () => {
  const group = (i) => ({ expected: 'OK', stakes: i < 12 ? 'broken' : i < 14 ? 'tiny' : 'fine' });
  const r = compare(list(60, () => ok()), list(60, (i) => (i < 9 || i === 12 || i === 13 ? bad() : ok())), {}, group);
  assert.equal(r.verdict, 'HOLD');
  assert.equal(r.check('slice_regression').group, 'broken');
});

test("for pairs of single answers the chance of a drop is McNemar's exact test, one-sided", () => {
  const pairs = (worse, better) => [...list(worse, () => ({ n: 1, b: 1, m: 1, c: 0 })), ...list(better, () => ({ n: 1, b: 0, m: 1, c: 1 })), ...list(9, () => ({ n: 1, b: 1, m: 1, c: 1 }))];
  const choose = (n, k) => (k ? (choose(n, k - 1) * (n - k + 1)) / k : 1);
  for (const [w, b] of [[1, 0], [7, 0], [5, 2], [12, 4], [3, 9]]) {
    let wanted = 0;
    for (let k = 0; k <= b; k++) wanted += choose(w + b, k) / 2 ** (w + b);
    assert.ok(Math.abs(chanceOfDrop(pairs(w, b)) - wanted) < 1e-12, `${w} worse, ${b} better`);
  }
});

// --- how much worse it could be ---

test('a question that falls to half can still ship, but the report says how much worse it could be', () => {
  const today = list(20, () => eight(8));
  const now = list(20, (i) => eight(i ? 8 : 5));
  const r = compare(today, now);
  assert.equal(r.verdict, 'SHIP');
  assert.ok(r.replay.interval.low < -0.03 && r.replay.interval.high > 0, JSON.stringify(r.replay.interval));
  assert.equal(compare(today, now, { maxPossibleDrop: 0.03 }).verdict, 'ESCALATE');
  assert.equal(compare(today, now, { maxPossibleDrop: 0.1 }).verdict, 'SHIP');
  assert.equal(compare(today, today, { maxPossibleDrop: 0.03 }).verdict, 'SHIP');
  const five = (x) => x.slice(0, 5);
  assert.equal(compare(five(today), five(today), { maxPossibleDrop: 0.03 }).verdict, 'ESCALATE', 'five questions cannot show that');
});

test('the range holds the real change about 95 times out of 100', () => {
  const random = numbers(9);
  const roll = (n, p) => list(n, () => random() < p).filter(Boolean).length;
  const mixed = list(20, (i) => (i < 14 ? 1 : 0.7));
  for (const [answers, after] of [[8, (p) => p], [8, (p, i) => (i ? p : 0.5)], [8, (p) => p - 0.1], [1, (p) => p - 0.1], [3, (p, i) => (i < 4 ? 0.5 : p)]]) {
    const now = mixed.map(after);
    const real = now.reduce((a, p, i) => a + p - mixed[i], 0) / 20;
    let held = 0;
    for (let i = 0; i < 600; i++) {
      const range = changeInterval(mixed.map((p, k) => ({ n: answers, b: roll(answers, p), m: answers, c: roll(answers, now[k]) })));
      if (range.low <= real + 1e-9 && range.high >= real - 1e-9) held++;
    }
    assert.ok(held >= 555, `${held} of 600 with ${answers} answers`); // 95% is 570, and 555 is almost three standard errors below
  }
});

test('the range is the same seen from the other side, and the formula behind it finds the best fit', () => {
  const cases = [{ n: 8, b: 8, m: 8, c: 5 }, { n: 5, b: 2, m: 7, c: 6 }, { n: 3, b: 0, m: 3, c: 0 }];
  const there = changeInterval(cases);
  const back = changeInterval(cases.map(({ n, b, m, c }) => ({ n: m, b: c, m: n, c: b })));
  assert.ok(Math.abs(there.low + back.high) < 1e-9 && Math.abs(there.high + back.low) < 1e-9);
  const fit = (k, p) => (k ? k * Math.log(Math.max(1e-300, p)) : 0);
  for (const { n, b, m, c } of cases) {
    for (const delta of [-0.7, -0.2, 0, 0.1, 0.6]) {
      const how = (p) => fit(c, p) + fit(m - c, 1 - p) + fit(b, p - delta) + fit(n - b, 1 - p + delta);
      const best = Math.max(...list(2001, (i) => Math.max(0, delta) + (i / 2000) * (1 - Math.abs(delta))).map(how));
      assert.ok(how(bestFit(b, n, c, m, delta).now) >= best - 1e-9, `${b}/${n} ${c}/${m} at ${delta}`);
    }
  }
  assert.equal(changeInterval([]), null);
});

// --- answers that depend on each other ---

test('wrong answers that come together in one batch ask for a person', () => {
  const batch = (wrong) => list(20, (i) => list(8, (k) => ({ label: wrong(i, k) ? 'NO' : 'OK', batch: `hour ${k}` })));
  const spread = batch((i, k) => i < 12 && k === i % 8);
  const clumped = batch((i, k) => i < 12 && k === 3);
  assert.equal(compare(spread, spread).verdict, 'SHIP');
  const r = compare(spread, clumped);
  assert.equal(r.verdict, 'ESCALATE');
  assert.match(whyInWords(r.gate, r.replay).first, /come together in the same batches/);
  assert.equal(compare(spread, clumped.map((a) => a.map(({ label }) => ({ label })))).verdict, 'SHIP', 'without batches nobody can see it');
});

test('answers that do not depend on each other are rarely called clumped, and the result is the same every time', () => {
  const random = numbers(3);
  let called = 0;
  for (let i = 0; i < 150; i++) {
    const p = chanceOfClumping(list(15, () => list(8, (k) => ({ batch: k, right: random() < 0.8 }))));
    if (p <= 0.05) called++;
  }
  assert.ok(called <= 16, `${called} of 150`); // 5% is 7.5
  const some = list(10, (i) => list(6, (k) => ({ batch: k, right: (i * k) % 4 !== 1 })));
  assert.equal(chanceOfClumping(some), chanceOfClumping(some));
  assert.equal(chanceOfClumping(list(5, (i) => list(4, () => ({ batch: i, right: true })))), null, 'every question in a batch of its own shows nothing');
});

test('the page about what it misses has the numbers that come out here', () => {
  const page = fs.readFileSync(new URL('../docs/WHAT-IT-MISSES.md', import.meta.url), 'utf8');
  for (const s of [0, 2]) {
    const row = shipsRow([{}, ...DROPS.map((d) => ({ maxPossibleDrop: d }))].map((policy) => line({ size: 20, answers: 8, s, policy })));
    assert.ok(page.includes(row), row);
  }
  for (const s of [0, 1, 5]) {
    const row = onceRow(line({ size: 20, answers: 1, s }));
    assert.ok(page.includes(row), row);
  }
});
