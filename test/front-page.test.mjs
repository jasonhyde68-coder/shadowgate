import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (...args) => spawnSync(process.execPath, ['bin/shadowgate.mjs', ...args], { cwd: root, encoding: 'utf8' });
const page = fs.readFileSync(path.join(root, 'README.md'), 'utf8').replaceAll('\r\n', '\n'); // Git on Windows changes the line endings
const swap = (to) => run('diff', '--baseline', 'examples/model-swap/today.jsonl', '--candidate', `examples/model-swap/${to}.jsonl`);

test('the example on the front page gives what the page says', () => {
  const held = swap('new-model');
  assert.equal(held.status, 1);
  for (const line of page.match(/```text\n([\s\S]*?)```/)[1].trim().split('\n')) assert.ok(held.stdout.includes(line.trim()), line);
  const same = swap('today-again');
  assert.equal(same.status, 0);
  assert.match(same.stdout, /^\s*\[SHIP\]/);
  assert.match(same.stdout, /89\.4% -> 86\.9%/);
});

test('the table on the front page is counted from the files', () => {
  const share = (file, group) => {
    const rows = fs.readFileSync(path.join(root, 'examples/model-swap', file), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !group || r.stakes === group);
    return [rows.length, `${Math.round((100 * rows.filter((r) => r.label === 'OK').length) / rows.length)}%`];
  };
  const [n, today] = share('today.jsonl'), [, other] = share('new-model.jsonl');
  assert.ok(page.includes(`| All ${n} | ${today} | ${other} |`));
  const group = "things it can't see", [m, a] = share('today.jsonl', group), [, b] = share('new-model.jsonl', group);
  assert.ok(page.includes(`| The ${m} about ${group} | **${a}** | **${b}** |`));
});

test('every link on the pages leads somewhere', () => {
  for (const file of ['README.md', 'docs/REFERENCE.md', 'docs/WHAT-IT-MISSES.md', 'examples/model-swap/README.md', 'EXPERIMENTS.md']) {
    for (const [, to] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/\]\((?!https?:)([^)#]+)[^)]*\)/g)) assert.ok(fs.existsSync(path.join(root, path.dirname(file), to)), `${file}: ${to}`);
  }
});

test('asking for help is not an error', () => {
  for (const word of ['--help', '-h', 'help']) { const r = run(word); assert.equal(r.status, 0); assert.match(r.stdout, /diff/); }
});
