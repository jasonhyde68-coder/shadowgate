#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { SCENARIOS, getScenario } from '../datasets/index.mjs';
import { runShadowReplay } from '../src/replay.mjs';
import { evaluateGate } from '../src/gate.mjs';
import { loadFixtures, createFixtureFromOverride, saveFixture } from '../src/fixtures.mjs';
import { renderTriageHtml } from '../src/report.mjs';
import { runJsonlDiff } from '../src/jsonl.mjs';

const DEFAULT_FIXTURES_PATH = path.resolve(process.cwd(), 'fixtures', 'overrides.jsonl');

function parseArgs(argv) {
  const cmd = argv[2] || 'demo';
  const flags = {};
  for (let i = 3; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    }
  }
  return { cmd, flags };
}

function runScenario(scenarioId, mode = 'safe', fixturesPath = DEFAULT_FIXTURES_PATH) {
  const sc = getScenario(scenarioId);
  const fixtures = loadFixtures(fixturesPath, scenarioId);
  const candidateRunner = mode === 'regressed' ? sc.regressedRunner : sc.candidateRunner;
  const replay = runShadowReplay({
    scenario: sc.id,
    events: sc.events,
    fixtures,
    baselineRunner: sc.baselineRunner,
    candidateRunner,
    invariants: sc.invariants,
  });
  const gate = evaluateGate(replay, sc.policy);
  return { sc, replay, gate };
}

function printSummary({ sc, replay, gate }, mode) {
  const tag = gate.verdict === 'SHIP' ? '[SHIP]' : gate.verdict === 'HOLD' ? '[HOLD]' : '[ESCALATE]';
  console.log(`\n${tag} ${sc.title} (${sc.id} · candidate=${mode})`);
  console.log(`  Ref:       ${sc.reference}`);
  console.log(
    `  Accuracy:  ${(replay.baseline.accuracy * 100).toFixed(1)}% -> ${(replay.candidate.accuracy * 100).toFixed(1)}% (${replay.accuracyDelta >= 0 ? '+' : ''}${(replay.accuracyDelta * 100).toFixed(1)}%)`
  );
  console.log(
    `  Diff:      improved=${replay.counts.improved}, regressed=${replay.counts.regressed}, fixture_broken=${replay.counts.fixture_regressed}, invariant_fails=${replay.candidate.invariantViolations}`
  );
  console.log(
    `  Ops:       p95=${replay.candidate.p95LatencyMs}ms, cost=$${replay.candidate.costPer1kUsd.toFixed(2)}/1k (${replay.costSavingsVsFrontierPct}% saved vs all-frontier)`
  );
  console.log(`  Routing:   ${JSON.stringify(replay.candidate.tierCounts)}`);
  if (gate.reasons.length) {
    console.log('  Blockers:');
    for (const r of gate.reasons) console.log(`    - ${r}`);
  }
}

const { cmd, flags } = parseArgs(process.argv);
const fixturesPath = flags.fixtures ? path.resolve(flags.fixtures) : DEFAULT_FIXTURES_PATH;

if (cmd === 'demo') {
  console.log('ShadowGate v0.1 — Offline Production Shadow-Eval & Rollout Gate Demo');
  console.log('Running all 3 real-world ML replay scenarios (safe tiered router vs regressed candidate)...');
  for (const id of Object.keys(SCENARIOS)) {
    printSummary(runScenario(id, 'safe', fixturesPath), 'safe');
    printSummary(runScenario(id, 'regressed', fixturesPath), 'regressed');
  }
  const sample = runScenario('fraud-radar', 'regressed', fixturesPath);
  const outHtml = path.resolve(process.cwd(), 'shadowgate-report.html');
  fs.writeFileSync(
    outHtml,
    renderTriageHtml({
      scenarioMeta: sample.sc,
      replay: sample.replay,
      gate: sample.gate,
      candidateMode: 'regressed',
      interactive: false,
    }),
    'utf8'
  );
  console.log(`\nWrote visual triage report: ${outHtml}`);
  process.exit(0);
}

if (cmd === 'diff') {
  if (!flags.baseline || !flags.candidate) {
    console.error(
      'Usage: shadowgate diff --baseline <file.jsonl> --candidate <file.jsonl> [--rules rules.json] [--policy policy.json] [--fixtures overrides.jsonl] [--report out.html] [--json]'
    );
    process.exit(2);
  }
  const res = runJsonlDiff({
    baselinePath: path.resolve(flags.baseline),
    candidatePath: path.resolve(flags.candidate),
    rulesPath: flags.rules ? path.resolve(flags.rules) : null,
    policyPath: flags.policy ? path.resolve(flags.policy) : null,
    fixturesPath: flags.fixtures ? path.resolve(flags.fixtures) : null,
    scenario: flags.scenario || 'jsonl-diff',
  });
  const scMeta = {
    id: res.replay.scenario,
    title: `JSONL Shadow Diff (${path.basename(flags.baseline)} -> ${path.basename(flags.candidate)})`,
    reference: `baseline=${flags.baseline} · candidate=${flags.candidate}`,
  };
  if (flags.report) {
    const outPath = path.resolve(flags.report);
    fs.writeFileSync(
      outPath,
      renderTriageHtml({
        scenarioMeta: scMeta,
        replay: res.replay,
        gate: res.gate,
        candidateMode: path.basename(flags.candidate),
        interactive: false,
      }),
      'utf8'
    );
  }
  if (flags.json) {
    console.log(JSON.stringify({ gate: res.gate, unmatchedIds: res.unmatchedIds, summary: res.replay }, null, 2));
  } else {
    printSummary({ sc: scMeta, replay: res.replay, gate: res.gate }, 'jsonl');
    if (res.unmatchedIds.length) {
      console.log(`  Unmatched IDs skipped: ${res.unmatchedIds.join(', ')}`);
    }
    if (flags.report) {
      console.log(`  Report written: ${path.resolve(flags.report)}`);
    }
  }
  process.exit(res.gate.exitCode);
}

if (cmd === 'check') {
  const scenarioId = flags.scenario || 'fraud-radar';
  const mode = flags.mode || 'safe';
  const res = runScenario(scenarioId, mode, fixturesPath);
  if (flags.json) {
    console.log(JSON.stringify({ scenario: scenarioId, mode, gate: res.gate, summary: res.replay }, null, 2));
  } else {
    printSummary(res, mode);
  }
  process.exit(res.gate.exitCode);
}

if (cmd === 'report') {
  const scenarioId = flags.scenario || 'fraud-radar';
  const mode = flags.mode || 'safe';
  const res = runScenario(scenarioId, mode, fixturesPath);
  const outPath = path.resolve(flags.out || 'shadowgate-report.html');
  fs.writeFileSync(
    outPath,
    renderTriageHtml({
      scenarioMeta: res.sc,
      replay: res.replay,
      gate: res.gate,
      candidateMode: mode,
      interactive: false,
    }),
    'utf8'
  );
  console.log(`Report written to ${outPath} (verdict=${res.gate.verdict})`);
  process.exit(0);
}

if (cmd === 'override') {
  const scenarioId = flags.scenario;
  const id = flags.id;
  const expectedDecision = flags.expect;
  if (!scenarioId || !id || !expectedDecision) {
    console.error('Usage: shadowgate override --scenario <id> --id <eventId> --expect <LABEL> [--rationale "..."]');
    process.exit(2);
  }
  const sc = getScenario(scenarioId);
  const ev = sc.events.find((e) => e.id === id);
  if (!ev) {
    console.error(`Event "${id}" not found in scenario "${scenarioId}".`);
    process.exit(2);
  }
  const fx = createFixtureFromOverride({
    id,
    scenario: scenarioId,
    event: ev,
    expectedDecision,
    rationale: flags.rationale || 'Expert override locked from CLI',
  });
  saveFixture(fixturesPath, fx);
  console.log(`Locked CI regression fixture ${scenarioId}/${id} => ${expectedDecision} in ${fixturesPath}`);
  process.exit(0);
}

if (cmd === 'ui') {
  const port = Number(flags.port || 4310);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (req.method === 'POST' && url.pathname === '/api/override') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          const sc = getScenario(payload.scenario);
          const ev = sc.events.find((e) => e.id === payload.id);
          if (!ev) throw new Error('Event not found');
          const fx = createFixtureFromOverride({
            id: payload.id,
            scenario: payload.scenario,
            event: ev,
            expectedDecision: payload.expectedDecision,
            rationale: payload.rationale || 'Locked from ShadowGate UI',
          });
          saveFixture(fixturesPath, fx);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, fixture: fx }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    const scenarioId = url.searchParams.get('scenario') || 'fraud-radar';
    const mode = url.searchParams.get('mode') || 'regressed';
    try {
      const result = runScenario(scenarioId, mode, fixturesPath);
      const html = renderTriageHtml({
        scenarioMeta: result.sc,
        replay: result.replay,
        gate: result.gate,
        candidateMode: mode,
        interactive: true,
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end(err.message);
    }
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`ShadowGate Triage UI running at http://127.0.0.1:${port}`);
  });
} else {
  console.error(`Unknown command "${cmd}". Commands: demo, diff, check, report, override, ui`);
  process.exit(2);
}
