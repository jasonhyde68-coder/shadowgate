import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SITUATIONS, line, waysRow, pct } from '../benchmarks/measure-misses.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowgate-prints-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name, rows) => { const to = path.join(dir, name); fs.writeFileSync(to, rows.map((r) => JSON.stringify(r)).join('\n')); return to; };
const diff = (base, cand, ...more) => spawnSync(process.execPath, ['bin/shadowgate.mjs', 'diff', '--baseline', file('b.jsonl', base), '--candidate', file('c.jsonl', cand), ...more], { cwd: root, encoding: 'utf8' }).stdout;
const lookAt = (out) => (out.match(/ {2}Look at:\n((?: {4}- .*\n?)*)/)?.[1] || '').split('\n').map((l) => l.replace(/^\s*- /, '')).filter(Boolean);
const one = (id, label, expected = 'OK') => ({ id, label, expected });
const often = (id, right, of = 8) => Array.from({ length: of }, (_, i) => ({ ...one(id, i < right ? 'OK' : 'FAULT'), run: i + 1 }));

test('a held version names the cases that got worse, and not the ones that may be chance', () => {
  const base = [...often('broke', 8), ...often('slipped', 8), ...often('same', 8)];
  assert.deepEqual(lookAt(diff(base, [...often('broke', 0), ...often('slipped', 7), ...often('same', 8)])), ['broke: right 8 of 8 today, 0 of 8 now']);
});

test('with one answer per case it says what the answer was and what it is now', () => {
  assert.deepEqual(lookAt(diff([one('a', 'OK'), one('b', 'OK')], [one('a', 'OK'), one('b', 'NO')])), ['b: OK today, NO now, right is OK']);
});

test('broken rules, lost answers and changes nobody has judged are named too', () => {
  const rules = path.join(dir, 'rules.json');
  fs.writeFileSync(rules, JSON.stringify([{ code: 'NEVER', whenLabel: 'PAY', message: 'never pay' }, { code: 'RATHER_NOT', severity: 'soft', whenLabel: 'MAYBE' }]));
  const base = [one('rule', 'OK'), one('lost', 'OK'), { id: 'open', label: 'A' }];
  assert.deepEqual(lookAt(diff(base, [one('rule', 'PAY'), { id: 'open', label: 'B' }], '--rules', rules)),
    ['rule: breaks NEVER: OK today, PAY now, right is OK', 'lost: no answer', 'open: A today, B now, nobody has said what is right']);
  assert.deepEqual(lookAt(diff([one('s', 'MAYBE', 'MAYBE')], [one('s', 'MAYBE', 'MAYBE')], '--rules', rules)), ['s: soft rule RATHER_NOT']);
  assert.deepEqual(lookAt(diff([...often('x', 8), ...often('y', 8)], [...often('x', 8), ...often('y', 6, 6)])), ['y: 2 of 8 answers missing']);
});

test('many cases are cut short, and it says how many are left', () => {
  const ids = Array.from({ length: 13 }, (_, i) => `c${i}`);
  const out = lookAt(diff(ids.map((i) => one(i, 'OK')), ids.map((i) => one(i, 'NO'))));
  assert.equal(out.length, 11);
  assert.equal(out[10], 'and 3 more. --report out.html shows them all');
});

test('a version that ships has nothing to look at', () => assert.ok(!diff([one('a', 'OK')], [one('a', 'OK')]).includes('Look at')));

test('a name from the data cannot rewrite what the screen says', () => {
  const name = 'a\u001b[2J\r\n[SHIP]';
  const out = diff([one(name, 'OK')], [one(name, 'NO')]);
  assert.match(out, /a\?\[2J\?\?\[SHIP\]: OK today/);
  assert.ok(!out.includes('\u001b') && !/^\[SHIP\]/m.test(out));
});

test('the page about what it misses has the numbers that come out', () => {
  const page = fs.readFileSync(path.join(root, 'docs/WHAT-IT-MISSES.md'), 'utf8');
  SITUATIONS.forEach((_, s) => { const row = waysRow(line({ size: 20, answers: 8, s })); assert.ok(page.includes(row), row); });
  const half = line({ size: 20, answers: 8, s: 2 }).shadowgate;
  assert.equal(Math.round(1000 / half.HOLD), 6, `the front page says 5 out of 6 slip through, held ${pct(half.HOLD)}`);
});

test('a broken correction is not also called worse when today was wrong too', () => {
  const fixtures = path.join(dir, 'corrections.jsonl');
  const base = file('fix.jsonl', [one('a', 'OK'), one('b', 'OK')]);
  const lock = spawnSync(process.execPath, ['bin/shadowgate.mjs', 'override', '--baseline', base, '--id', 'a', '--expect', 'NO', '--new-label', '--fixtures', fixtures], { cwd: root, encoding: 'utf8' });
  assert.equal(lock.status, 0, lock.stderr);
  const out = diff([one('a', 'OK'), one('b', 'OK')], [one('a', 'OK'), one('b', 'OK')], '--fixtures', fixtures);
  assert.match(out, /\[HOLD\]/);
  assert.match(out, /Broken human corrections: got 1/);
  assert.doesNotMatch(out, /Cases that got worse/);
  assert.deepEqual(lookAt(out), ['a: a correction is broken: OK today, OK now, right is NO']);
});

test('group names that only differ in capitals or spaces are pointed out', () => {
  const rows = ['High', 'high ', 'low'].map((group, i) => ({ ...one(`c${i}`, 'OK'), group }));
  assert.match(diff(rows, rows), /separate groups, though only capitals or spaces differ: "High", "high "/);
  assert.doesNotMatch(diff(rows.slice(1), rows.slice(1)), /separate groups/);
});

test('the command in the report can be copied as it is', () => {
  const report = path.join(dir, 'r.html');
  diff([one('a', 'OK')], [one('a', 'NO')], '--report', report);
  const page = fs.readFileSync(report, 'utf8');
  assert.match(page, /node bin\/shadowgate\.mjs override --baseline/);
  assert.doesNotMatch(page, /[^/]shadowgate override/);
});

for (const group of [0, false, '__proto__']) {
  test('a drop cannot hide in group ' + group, () => {
    const rows = (after) => Array.from({ length: 20 }, (_, i) =>
      often('q' + i, i < 4 ? (after ? 4 : 8) : (after ? 8 : 7))
        .map(r => i < 4 ? { ...r, group } : r)).flat();
    const out = diff(rows(false), rows(true));
    assert.match(out, /\[HOLD\]/, out);
    assert.match(out, /Worst clear drop/);
  });
}

test('the list names a request for human intervention', () => {
  const row = one('review', 'OK');
  assert.deepEqual(lookAt(diff([row], [{ ...row, needsHuman: true }])), ['review: needs human review']);
});

test('an unjudged change shows the new minority answer', () => {
  const rows = often('open', 8).map(({expected, ...r}) => r);
  const after = rows.map((r,i) => i ? r : { ...r, label: 'NEW' });
  assert.match(lookAt(diff(rows, after)).join(' '), /NEW/);
});

test('the report shows the group name that was given, also when it is 0', () => {
  const row = { ...one('a', 'OK'), group: 0 };
  const base = file('zero-b.jsonl', [row]);
  const out = spawnSync(process.execPath, ['bin/shadowgate.mjs', 'diff', '--baseline', base, '--candidate', base, '--json'], { cwd: root, encoding: 'utf8' });
  assert.match(out.stdout, /"stakes": ?0/);
  assert.doesNotMatch(out.stdout, /"stakes": ?"normal"/);
});

test('group 1 and group "1" are one group everywhere', () => {
  const rows = often('a', 8).map((r, i) => ({ ...r, group: i % 2 ? '1' : 1 }));
  const out = diff(rows, rows.map((r) => ({ ...r, group: '1' })));
  assert.match(out, /\[SHIP\]/);
  assert.doesNotMatch(out, /another group/);
  assert.match(diff(rows, rows.map((r) => ({ ...r, group: '2' }))), /another group/);
});

test('a drop that may be chance is named too, the largest first, and apart from what clearly got worse', () => {
  const rows = (...right) => right.flatMap((r, i) => often('q' + i, r));
  const held = diff(rows(8, 8, 8, 8), rows(0, 7, 4, 8));
  assert.deepEqual(lookAt(held), ['q0: right 8 of 8 today, 0 of 8 now']);
  assert.match(held, /Lower, but that can be chance:\r?\n\s+- q2: right 8 of 8 today, 4 of 8 now\r?\n\s+- q1: right 8 of 8 today, 7 of 8 now\r?\n/);
  const ships = diff(rows(8, 7, 8, 8), rows(7, 8, 8, 8));
  assert.match(ships, /\[SHIP\][\s\S]*Lower, but that can be chance:\r?\n\s+- q0: right 8 of 8 today, 7 of 8 now/);
  assert.doesNotMatch(diff(rows(8, 8), rows(8, 8)), /can be chance:/);
});
