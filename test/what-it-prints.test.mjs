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
