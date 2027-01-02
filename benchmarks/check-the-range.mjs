#!/usr/bin/env node
/**
 * Does the range hold the real change as often as it says, 95 times out of 100?
 *
 * Every answer here is made up by chance, so the real change is known. 40 situations: 8 kinds of change, each with 5
 * numbers of questions and answers, 1,500 times each. The same starting number gives the same table. No AI is asked.
 *
 *   node benchmarks/check-the-range.mjs        in about 10 seconds
 */
import { changeInterval } from '../src/interval.mjs';

let state = 20270101;
/** mulberry32: small, and the same everywhere */
function dice() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const list = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const right = (times, p) => list(times, () => dice() < p).filter(Boolean).length;

const mixed = (i) => (i % 10 < 7 ? 1 : [0.5, 0.7, 0.9][i % 3]); // 7 of 10 questions always right, the others vary
const SITUATIONS = [
  ['Always right, nothing changed', () => 1, (p) => p],
  ['Nothing changed', mixed, (p) => p],
  ['One question from always right to always wrong', mixed, (p, i) => (i ? p : 0)],
  ['One question from always right to half the time', mixed, (p, i) => (i ? p : 0.5)],
  ['Four questions from always right to half the time', mixed, (p, i) => (i < 4 ? 0.5 : p)],
  ['Every question 10 points lower', mixed, (p) => Math.max(0, p - 0.1)],
  ['Half of them 30 points lower, half 30 higher', (i) => (i % 2 ? 1 : 0.6), (p, i) => (i % 2 ? 0.7 : 0.9)],
  ['Right half the time, nothing changed', () => 0.5, (p) => p],
];
const SIZES = [[20, 8], [20, 3], [20, 1], [100, 1], [6, 8]]; // questions, answers to each
const TIMES = 1500;

const all = [];
console.log(`| What really happened | ${SIZES.map(([q, a]) => `${q} questions, ${a} answer${a === 1 ? '' : 's'}`).join(' | ')} |`);
console.log(`|---|${SIZES.map(() => '---|').join('')}`);
for (const [name, start, after] of SITUATIONS) {
  const cells = SIZES.map(([questions, answers]) => {
    const today = list(questions, start);
    const now = today.map(after);
    const real = now.reduce((a, p, i) => a + p - today[i], 0) / questions;
    let held = 0;
    for (let t = 0; t < TIMES; t++) {
      const range = changeInterval(today.map((p, i) => ({ n: answers, b: right(answers, p), m: answers, c: right(answers, now[i]) })));
      if (range.low <= real + 1e-9 && range.high >= real - 1e-9) held++;
    }
    all.push(held / TIMES);
    return `${((held / TIMES) * 100).toFixed(1)}%`;
  });
  console.log(`| ${name} | ${cells.join(' | ')} |`);
}
console.log(`\nThe range held the real change in ${(Math.min(...all) * 100).toFixed(1)}% to ${(Math.max(...all) * 100).toFixed(1)}% of the comparisons, depending on the situation.`);
