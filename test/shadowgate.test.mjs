import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  runInvariants,
  noHighValueRiskyApprove,
  noTrustedCustomerAutoBlock,
  storeWorldStateDissonance,
  noUnverifiedDestructiveAction,
  sev1MustEscalate,
  runTieredRoute,
  runShadowReplay,
  evaluateGate,
  loadFixtures,
  createFixtureFromOverride,
  saveFixture,
  renderTriageHtml,
  runJsonlDiff,
  mcnemarTest,
  wilsonInterval,
  calibrationStats,
} from '../src/index.mjs';
import { SCENARIOS, getScenario } from '../datasets/index.mjs';
import { runAllExperiments } from '../benchmarks/run-experiments.mjs';

test('tiered router resolves clear cases at heuristic tier and escalates low-confidence/high-stakes', () => {
  const tiers = [
    {
      name: 'heuristic',
      minConfidence: 0.9,
      escalateOnHighStakes: true,
      defaultLatencyMs: 2,
      defaultCostUsd: 0.00001,
      evaluate: (e) => ({ label: e.easy ? 'ALLOW' : 'UNSURE', confidence: e.easy ? 0.96 : 0.5 }),
    },
    {
      name: 'fast_model',
      minConfidence: 0.85,
      defaultLatencyMs: 20,
      defaultCostUsd: 0.001,
      evaluate: (e) => ({ label: e.hard ? 'REVIEW' : 'ALLOW', confidence: e.hard ? 0.6 : 0.92 }),
    },
  ];

  const fast = runTieredRoute({ easy: true, stakes: 'normal' }, tiers);
  assert.equal(fast.tierUsed, 'heuristic');
  assert.equal(fast.needsHuman, false);
  assert.equal(fast.latencyMs, 2);

  const escalated = runTieredRoute({ easy: true, stakes: 'high' }, tiers);
  assert.equal(escalated.tierUsed, 'fast_model');
  assert.equal(escalated.trail[0].escalationReason, 'high_stakes');

  const human = runTieredRoute({ easy: false, hard: true, stakes: 'normal' }, tiers);
  assert.equal(human.tierUsed, 'human_review');
  assert.equal(human.needsHuman, true);
});

test('domain invariants catch fraud, world-state dissonance, and incident safety violations', () => {
  const fraudBad = runInvariants(
    { amountUsd: 2200, velocity1h: 5, newDevice: true },
    { label: 'APPROVE' },
    [noHighValueRiskyApprove]
  );
  assert.equal(fraudBad.length, 1);
  assert.equal(fraudBad[0].code, 'HIGH_VALUE_RISKY_APPROVE');

  const loyalBlock = runInvariants(
    { accountAgeDays: 900, chargebackCount: 0, velocity1h: 1, geoMismatch: false },
    { label: 'BLOCK' },
    [noTrustedCustomerAutoBlock]
  );
  assert.equal(loyalBlock.length, 1);
  assert.equal(loyalBlock[0].code, 'TRUSTED_CUSTOMER_AUTO_BLOCK');

  const dissonance = runInvariants(
    { recentDriverCancels15m: 4, addressGpsDeltaMeters: 15 },
    { label: 'OPEN' },
    [storeWorldStateDissonance]
  );
  assert.equal(dissonance.length, 1);
  assert.equal(dissonance[0].code, 'WORLD_STATE_DISSONANCE');

  const destructive = runInvariants(
    { destructiveAction: true, telemetryVerified: false },
    { label: 'AUTO_REMEDIATE' },
    [noUnverifiedDestructiveAction]
  );
  assert.equal(destructive.length, 1);
  assert.equal(destructive[0].code, 'UNVERIFIED_DESTRUCTIVE_REMEDIATION');

  const sev1 = runInvariants({ severity: 'SEV1' }, { label: 'AUTO_CLOSE' }, [sev1MustEscalate]);
  assert.equal(sev1.length, 1);
  assert.equal(sev1[0].code, 'SEV1_AUTO_CLOSED');
});

test('all 3 built-in examples SHIP with guardrailed tiered router and HOLD on regressed candidate', () => {
  for (const id of Object.keys(SCENARIOS)) {
    const sc = getScenario(id);

    const safeReplay = runShadowReplay({
      scenario: sc.id,
      events: sc.events,
      baselineRunner: sc.baselineRunner,
      candidateRunner: sc.candidateRunner,
      invariants: sc.invariants,
    });
    const safeGate = evaluateGate(safeReplay, sc.policy);
    assert.equal(safeGate.verdict, 'SHIP', `${id} safe candidate should SHIP: ${safeGate.reasons.join('; ')}`);
    assert.equal(safeGate.exitCode, 0);
    assert.equal(safeReplay.candidate.invariantViolations, 0);
    assert.ok(safeReplay.accuracyDelta > 0, `${id} safe candidate should improve over baseline`);
    assert.ok(safeReplay.costSavingsVsFrontierPct >= 50, `${id} tiered routing should save >= 50% vs all-frontier`);

    const badReplay = runShadowReplay({
      scenario: sc.id,
      events: sc.events,
      baselineRunner: sc.baselineRunner,
      candidateRunner: sc.regressedRunner,
      invariants: sc.invariants,
    });
    const badGate = evaluateGate(badReplay, sc.policy);
    assert.equal(badGate.verdict, 'HOLD', `${id} regressed candidate must HOLD`);
    assert.equal(badGate.exitCode, 1);
    assert.ok(badReplay.candidate.invariantViolations >= 1);
  }
});

test('expert override locks a permanent JSONL regression fixture that blocks future deploys', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadowgate-test-'));
  const fxPath = path.join(tmpDir, 'overrides.jsonl');
  const sc = getScenario('fraud-radar');
  const targetEvent = sc.events.find((e) => e.id === 'tx-101');

  // Expert overrides tx-101 to require REVIEW (simulating a newly discovered edge rule)
  const fx = createFixtureFromOverride({
    id: targetEvent.id,
    scenario: sc.id,
    event: targetEvent,
    expectedDecision: 'REVIEW',
    rationale: 'Synthetic partner test account must route to review',
  });
  saveFixture(fxPath, fx);

  const loaded = loadFixtures(fxPath, sc.id);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].expectedDecision, 'REVIEW');

  const replay = runShadowReplay({
    scenario: sc.id,
    events: sc.events,
    fixtures: loaded,
    baselineRunner: sc.baselineRunner,
    candidateRunner: sc.candidateRunner,
    invariants: sc.invariants,
  });
  const gate = evaluateGate(replay, sc.policy);
  assert.equal(replay.counts.fixture_regressed, 1);
  assert.equal(gate.verdict, 'HOLD');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('visual triage HTML renders verdict, checks, and trace diffs cleanly', () => {
  const sc = getScenario('store-dissonance');
  const replay = runShadowReplay({
    scenario: sc.id,
    events: sc.events,
    baselineRunner: sc.baselineRunner,
    candidateRunner: sc.regressedRunner,
    invariants: sc.invariants,
  });
  const gate = evaluateGate(replay, sc.policy);
  const html = renderTriageHtml({ scenarioMeta: sc, replay, gate, candidateMode: 'regressed' });

  assert.match(html, /<h1><span class="verdict v-hold">HOLD:<\/span> /);
  assert.ok(html.includes('WORLD_STATE_DISSONANCE'));
  assert.ok(html.includes('st-204'));
});

test('CLI check returns exit 0 for safe candidate and exit 1 for regressed candidate', () => {
  const cli = path.resolve(process.cwd(), 'bin', 'shadowgate.mjs');
  const out = execFileSync(process.execPath, [cli, 'check', '--scenario', 'incident-triage', '--mode', 'safe'], {
    encoding: 'utf8',
  });
  assert.ok(out.includes('[SHIP]'));

  let failedCode = 0;
  try {
    execFileSync(process.execPath, [cli, 'check', '--scenario', 'incident-triage', '--mode', 'regressed'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (err) {
    failedCode = err.status;
  }
  assert.equal(failedCode, 1);
});

test('shadowgate diff evaluates arbitrary JSONL traces with declarative JSON rules and policy', () => {
  const root = process.cwd();
  const basePath = path.join(root, 'examples', 'baseline.jsonl');
  const goodPath = path.join(root, 'examples', 'candidate-good.jsonl');
  const badPath = path.join(root, 'examples', 'candidate-bad.jsonl');
  const rulesPath = path.join(root, 'examples', 'rules.json');
  const policyPath = path.join(root, 'examples', 'policy.json');

  const goodRes = runJsonlDiff({
    baselinePath: basePath,
    candidatePath: goodPath,
    rulesPath,
    policyPath,
  });
  assert.equal(goodRes.gate.verdict, 'SHIP');
  assert.equal(goodRes.replay.counts.improved, 1);
  assert.equal(goodRes.extraInCandidate.length + goodRes.missingFromCandidate.length, 0);

  const badRes = runJsonlDiff({
    baselinePath: basePath,
    candidatePath: badPath,
    rulesPath,
    policyPath,
  });
  assert.equal(badRes.gate.verdict, 'HOLD');
  assert.equal(badRes.replay.candidate.invariantViolations, 1);

  // CLI exit code verification on JSONL diff
  const cli = path.join(root, 'bin', 'shadowgate.mjs');
  const out = execFileSync(
    process.execPath,
    [cli, 'diff', '--baseline', basePath, '--candidate', goodPath, '--rules', rulesPath, '--policy', policyPath],
    { encoding: 'utf8' }
  );
  assert.ok(out.includes('[SHIP]'));

  let badExit = 0;
  try {
    execFileSync(
      process.execPath,
      [cli, 'diff', '--baseline', basePath, '--candidate', badPath, '--rules', rulesPath, '--policy', policyPath],
      { encoding: 'utf8', stdio: 'pipe' }
    );
  } catch (err) {
    badExit = err.status;
  }
  assert.equal(badExit, 1);
});

test('paired McNemar, Wilson CI, and calibration primitives compute exact bounds', () => {
  const noise = mcnemarTest(1, 3);
  assert.equal(noise.significantAt05, false);
  assert.ok(noise.pValue > 0.5);

  const realLift = mcnemarTest(0, 16);
  assert.equal(realLift.significantAt05, true);
  assert.ok(realLift.pValue < 0.001);

  const ci = wilsonInterval(90, 100);
  assert.ok(ci.low > 0.82 && ci.high < 0.95);

  const cal = calibrationStats([
    { confidence: 0.95, correct: false },
    { confidence: 0.95, correct: true },
  ]);
  assert.equal(cal.overconfidentErrors, 1);
  assert.equal(cal.overconfidentErrorRate, 0.5);
});

test('hand-written cases: every bad version is held and every good one ships', () => {
  const rows = runAllExperiments();
  const good = rows.filter((r) => r.expectedVerdict === 'SHIP');
  assert.equal(good.length, 5);
  for (const g of good) assert.equal(g.shadowGateVerdict, 'SHIP', g.name);

  const traps = rows.filter((r) => r.expectedVerdict === 'HOLD');
  assert.equal(traps.length, 6);
  assert.equal(traps.filter((t) => t.caughtByNaive).length, 0);
  assert.equal(traps.filter((t) => t.caughtByShadowGate).length, 6);
});
