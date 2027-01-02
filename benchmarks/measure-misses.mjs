#!/usr/bin/env node
/**
 * How often does real damage slip through, and how often is a version held although nothing changed?
 *
 * Every answer here is made up by chance, because only then the truth is known: this case is right 100% of the time
 * today, and 50% of the time in the new version. Each line is a situation, played many times with fresh answers.
 * The same starting number gives the same table. No AI is asked.
 *
 *   node benchmarks/measure-misses.mjs            the tables of docs/WHAT-IT-MISSES.md, in about a minute
 *   node benchmarks/measure-misses.mjs 200 --json  every number, with fewer plays
 */
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { runShadowReplay } from '../src/replay.mjs';
import { evaluateGate } from '../src/gate.mjs';

/** mulberry32: small, and the same everywhere */
function dice(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Like the example on the front page: of every 20 cases, 14 are right every time and 6 vary. Groups of 4. */
const VARY = [0.9, 0.85, 0.75, 0.65, 0.5, 0.35];
export function today(size) {
  return Array.from({ length: size }, (_, i) => ({ id: `case-${i}`, group: `group-${Math.floor(i / 4)}`, p: i % 20 < 14 ? 1 : VARY[(i % 20) - 14] }));
}
const change = (cases, which, to) => cases.map((c, i) => ({ ...c, p: which(i) ? to(c.p) : c.p }));

export const SITUATIONS = [
  { name: 'Nothing changed', worse: false, make: (t) => t },
  { name: 'One question, always right, is now always wrong', worse: true, make: (t) => change(t, (i) => i === 0, () => 0) },
  { name: 'One question, always right, is now right half the time', worse: true, make: (t) => change(t, (i) => i === 0, () => 0.5) },
  { name: 'A group of 4, always right, is now right half the time', worse: true, make: (t) => change(t, (i) => i < 4, () => 0.5) },
  { name: 'The same, while the questions that vary got better', worse: true, make: (t) => change(change(t, (i) => i < 4, () => 0.5), (i) => i % 20 >= 14, (p) => Math.min(1, p + 0.35)) },
  { name: 'Every question 10 points lower', worse: true, make: (t) => change(t, () => true, (p) => Math.max(0, p - 0.1)) },
];

/** Three ways to decide, on exactly the same answers. The first two are what people do without a tool like this. */
const WAYS = {
  average: (r) => (r.accuracyDelta < 0 ? 'HOLD' : 'SHIP'),
  anyLower: (r) => (r.rows.some((x) => x.candidate.right / x.candidate.of < x.baseline.right / x.baseline.of) ? 'HOLD' : 'SHIP'),
  shadowgate: (r, policy) => evaluateGate(r, policy).verdict,
};

export function play({ size, answers, situation, times, seed, policy = {} }) {
  const roll = dice(seed);
  const now = today(size);
  const next = situation.make(now);
  const ask = (p) => Array.from({ length: answers }, () => ({ label: roll() < p ? 'OK' : 'FAULT' }));
  const events = now.map((c) => ({ id: c.id, stakes: c.group, expected: 'OK' }));
  const before = new Map(now.map((c) => [c.id, c.p]));
  const after = new Map(next.map((c) => [c.id, c.p]));
  const tally = Object.fromEntries(Object.keys(WAYS).map((w) => [w, { HOLD: 0, ESCALATE: 0, SHIP: 0 }]));
  for (let i = 0; i < times; i++) {
    const replay = runShadowReplay({ events, baselineRunner: (e) => ask(before.get(e.id)), candidateRunner: (e) => ask(after.get(e.id)) });
    for (const [name, way] of Object.entries(WAYS)) tally[name][way(replay, policy)]++;
  }
  return tally;
}

/** The starting number depends only on the situation, so one line can be played again by itself. */
export function line({ size, answers, s, times = 1000, policy }) {
  return { size, answers, situation: SITUATIONS[s].name, policy, ...play({ size, answers, situation: SITUATIONS[s], times, policy, seed: 20270101 + s + answers * 100 + size * 10000 }) };
}
/** Never rounds 998 of 1,000 up to "always". */
export const pct = (k, times = 1000) => (k === 0 || k === times ? `${k / times * 100}%` : `${((k / times) * 100).toFixed(k < times / 100 || k > times * 0.99 ? 1 : 0)}%`);

export const waysRow = (r, times) => `| ${r.situation} | ${pct(r.average.HOLD, times)} | ${pct(r.anyLower.HOLD, times)} | **${pct(r.shadowgate.HOLD, times)}** |`;
export const answersRow = (rows, times) => `| ${rows[0].situation} | ${rows.map((r) => pct(r.shadowgate.HOLD, times)).join(' | ')} |`;

/** The extra lines: a limit on how much worse it could be, and one answer to each question. */
export const DROPS = [0.1, 0.05];
const ASKED = [0, 2].flatMap((s) => DROPS.map((d) => ({ size: 20, answers: 8, s, policy: { maxPossibleDrop: d } })));
const ONCE = [0, 1, 5].flatMap((s) => [20, 100].map((size) => ({ size, answers: 1, s })));
export const shipsRow = (rows, times) => `| ${rows[0].situation} | ${rows.map((r) => pct(r.shadowgate.SHIP, times)).join(' | ')} |`;
export const onceRow = (r, times) => `| ${r.situation} | ${r.size} | ${['SHIP', 'ESCALATE', 'HOLD'].map((v) => pct(r.shadowgate[v], times)).join(' | ')} |`;

/** Plays the lines side by side, on all but two of the processors. Every line has its own starting number, so the order changes nothing. */
async function playAll(jobs) {
  const rows = new Array(jobs.length);
  const order = jobs.map((_, i) => i).sort((a, b) => jobs[b].size * jobs[b].answers - jobs[a].size * jobs[a].answers); // the long ones first
  let next = 0;
  const workers = Math.min(jobs.length, Math.max(1, os.cpus().length - 2));
  await Promise.all(Array.from({ length: workers }, () => new Promise((done, failed) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: 'measure-misses' });
    const give = () => (next < order.length ? worker.postMessage({ i: order[next], job: jobs[order[next++]] }) : worker.terminate().then(done));
    worker.on('message', ({ i, row }) => {
      rows[i] = row;
      give();
    });
    worker.on('error', failed);
    give();
  })));
  return rows;
}

async function main() {
  const times = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || 1000);
  const counts = [3, 5, 8, 12, 20];
  const all = [20, 100].flatMap((size) => SITUATIONS.flatMap((_, s) => counts.map((answers) => ({ size, answers, s })))).concat(ASKED, ONCE);
  const rows = await playAll(all.map((job) => ({ ...job, times })));
  if (process.argv.includes('--json')) return console.log(JSON.stringify({ times, rows }, null, 1));
  const of = (size, name) => rows.filter((r) => r.size === size && r.situation === name && !r.policy);
  for (const size of [20, 100]) {
    console.log(`\n${size} questions, 8 answers each: held how often\n\n| What really happened | Only the average | Any question lower | ShadowGate |\n|---|---|---|---|`);
    for (const { name } of SITUATIONS) console.log(waysRow(of(size, name).find((r) => r.answers === 8), times));
    console.log(`\n${size} questions: held by ShadowGate, by the number of answers to each question\n\n| What really happened | ${counts.slice(1).join(' | ')} |\n|---|---|---|---|---|`);
    for (const { name } of SITUATIONS) console.log(answersRow(of(size, name).filter((r) => r.answers > 3), times));
  }
  console.log(`\n20 questions, 8 answers each: ships how often, by the drop you allow\n\n| What really happened | No limit | ${DROPS.map((d) => `At most ${d * 100} points`).join(' | ')} |\n|---|---|---|---|`);
  for (const s of [0, 2]) console.log(shipsRow([of(20, SITUATIONS[s].name).find((r) => r.answers === 8), ...rows.filter((r) => r.policy && r.situation === SITUATIONS[s].name)], times));
  console.log('\nOne answer to each question\n\n| What really happened | Questions | SHIP | ESCALATE | HOLD |\n|---|---|---|---|---|');
  for (const r of rows.filter((x) => x.answers === 1)) console.log(onceRow(r, times));
}
if (!isMainThread && workerData === 'measure-misses') parentPort.on('message', ({ i, job }) => parentPort.postMessage({ i, row: line(job) }));
else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
