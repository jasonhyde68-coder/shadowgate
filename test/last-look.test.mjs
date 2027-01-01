import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runJsonlDiff } from '../src/jsonl.mjs';
import { renderTriageHtml } from '../src/report.mjs';
import { casesLower } from '../src/words.mjs';

function compare(t, rows, rules = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'last-look-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baselinePath = path.join(dir, 'rows.jsonl');
  const rulesPath = path.join(dir, 'rules.json');
  fs.writeFileSync(baselinePath, rows.map(r => JSON.stringify(r)).join('\n'));
  fs.writeFileSync(rulesPath, JSON.stringify(rules));
  return runJsonlDiff({ baselinePath, candidatePath: baselinePath, rulesPath });
}
const page = (result, interactive) => renderTriageHtml({ ...result, interactive, scenarioMeta: { title: 'Trial', source: { baseline: 'rows.jsonl' } } });
const row = { id: 'ticket', label: 'OK', expected: 'OK' };

test('adding display text leaves the recorded event and verdict unchanged', t => {
  const rules = [{ code: 'review', all: [{ field: 'summary', op: '==', value: 'Ticket?' }] }];
  const before = compare(t, [row], rules);
  const after = compare(t, [{ ...row, question: 'Ticket?', answer: 'Yes' }], rules);
  assert.equal(after.gate.verdict, before.gate.verdict);
  assert.deepEqual(after.replay.rows[0].event, before.replay.rows[0].event);
  assert.ok(page(after, true).includes('Ticket?'));
});

test('both reports preserve distinct label and answer pairs beyond ten, as text', t => {
  const rows = Array.from({ length: 12 }, (_, run) => ({ ...row, run, question: 'A < B?', answer: 'Reply <' + run + '>' }));
  rows.push({ ...row, run: 12, label: 'A', answer: 'B\nC' }, { ...row, run: 13, label: 'A\nB', answer: 'C' });
  const result = compare(t, rows);
  for (const interactive of [false, true]) {
    const html = page(result, interactive);
    assert.ok(html.includes('A &lt; B?'));
    assert.ok(html.includes('Reply &lt;11&gt;'));
    assert.ok(html.includes('<b>A</b> B\nC'));
    assert.ok(html.includes('<b>A\nB</b> C'));
  }
});

test('possible declines rank by fraction lost with unequal run counts', () => {
  const rows = [ [7,8,6,8], [8,8,3,6], [8,8,6,8] ].map(([a,b,c,d], id) => ({
    id, status: 'maybe_worse', baseline: { right: a, of: b }, candidate: { right: c, of: d }
  }));
  assert.deepEqual(casesLower({ rows }).map(x => x.row.id), [1,2,0]);
});

test('a soft limit can fail on ESCALATE and a sample estimate is not a promise', t => {
  const soft = compare(t, [row], [{ code: 'check', severity: 'soft', whenLabel: 'OK' }]);
  assert.equal(soft.gate.verdict, 'ESCALATE');
  assert.ok(soft.gate.checks.some(c => c.id === 'soft_violations' && !c.ok));
  const few = compare(t, [1, 2].map(run => ({ ...row, run })));
  assert.equal(few.gate.verdict, 'ESCALATE');
  assert.ok(page(few, false).includes('may be needed'));
});

test('multiline labels and answers keep their own boundaries', t => {
  const result = compare(t, [
    { ...row, run: 1, label: 'A', answer: 'B\nC' },
    { ...row, run: 2, label: 'A\nB', answer: 'C' },
  ]);
  const html = page(result, true);
  assert.ok(html.includes('<b>A</b> B\nC'));
  assert.ok(html.includes('<b>A\nB</b> C'));
});
