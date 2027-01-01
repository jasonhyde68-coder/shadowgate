import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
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
    const rows = fs.readFileSync(path.join(root, 'examples/model-swap', file), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !group || r.group === group);
    return [rows.length, `${Math.round((100 * rows.filter((r) => r.label === 'OK').length) / rows.length)}%`];
  };
  const [n, today] = share('today.jsonl'), [, other] = share('new-model.jsonl');
  assert.ok(page.includes(`| All ${n} | ${today} | ${other} |`));
  const group = "things it can't see", [m, a] = share('today.jsonl', group), [, b] = share('new-model.jsonl', group);
  assert.ok(page.includes(`| The ${m} about ${group} | **${a}** | **${b}** |`));
});

test('the two lines on the front page work, and the report shows what was asked and answered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowgate-lines-'));
  try {
    const rows = page.match(/```json\r?\n([\s\S]*?)```/)[1].trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((r) => r.label === r.expected), [true, false], 'one right answer and one wrong one');
    const file = path.join(dir, 'a.jsonl');
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n'));
    const report = path.join(dir, 'r.html');
    assert.notEqual(run('diff', '--baseline', file, '--candidate', file, '--report', report).status, 2);
    const html = fs.readFileSync(report, 'utf8').replaceAll('&#39;', "'");
    for (const text of [rows[0].question, rows[0].answer, rows[1].answer]) assert.ok(html.includes(text), text);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every link on the pages leads somewhere', () => {
  for (const file of ['README.md', 'docs/REFERENCE.md', 'docs/WHAT-IT-MISSES.md', 'examples/model-swap/README.md', 'EXPERIMENTS.md']) {
    for (const [, to] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/\]\((?!https?:)([^)#]+)[^)]*\)/g)) assert.ok(fs.existsSync(path.join(root, path.dirname(file), to)), `${file}: ${to}`);
  }
});

test('every command on the pages runs as it is written', () => {
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shadow gate ')), 'a copy');
  fs.cpSync(root, copy, { recursive: true, filter: (from) => !/[\\/](\.git|node_modules)$/.test(from) });
  try {
    let ran = 0;
    for (const file of ['README.md', 'docs/REFERENCE.md']) {
      for (const [, block] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/```bash\r?\n([\s\S]*?)```/g)) {
        for (const line of block.split(/\r?\n/).filter((l) => l.startsWith('node bin/shadowgate.mjs'))) {
          const args = [...line.slice(5).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
          for (const a of args.filter((x) => /\.jsonl?$/.test(x))) assert.ok(fs.existsSync(path.join(copy, a)), `${file}: ${a}`);
          if (args[1] === 'ui') continue; // that one keeps running
          const r = spawnSync(process.execPath, args, { cwd: copy, encoding: 'utf8' });
          assert.notEqual(r.status, 2, `${file}: ${line}\n${r.stderr}`);
          ran++;
        }
      }
    }
    assert.ok(ran >= 6, `only ${ran} commands found`);
  } finally { fs.rmSync(path.dirname(copy), { recursive: true, force: true }); }
});

test('asking for help is not an error', () => {
  for (const word of ['--help', '-h', 'help']) { const r = run(word); assert.equal(r.status, 0); assert.match(r.stdout, /diff/); }
});
