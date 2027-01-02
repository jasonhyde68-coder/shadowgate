import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runShadowReplay, evaluateGate, runJsonlDiff, compileRule } from '../src/index.mjs';

/**
 * These cases were written by hand, each to set off one check. They show that the check does what it is for.
 * They say nothing about how often ShadowGate is right on real data.
 *
 * Averages-only gate, for comparison. It has none of the checks below, so it cannot catch what they catch.
 * It drops unmatched IDs, checks only global accuracy >= baseline,
 * p95 <= 250ms, and average cost/1k <= $5.00. No slice checks, no McNemar stats, no calibration,
 * no fail-closed field checks, no p99/max-unit-cost.
 */
/** The same limits for speed and cost for both gates, so that the difference between them is not the limits. */
const LIMITS = { maxP95LatencyMs: 250, maxCostPer1kUsd: 5.0 };

function naiveAggregateGate(events, baselineRunner, candidateRunner, { dropMissing = true } = {}) {
  const paired = [];
  for (const ev of events) {
    const b = baselineRunner(ev);
    const c = candidateRunner(ev);
    if (dropMissing && c.missing) continue;
    paired.push({ ev, b, c });
  }
  const n = paired.length || 1;
  const bAcc = paired.filter((x) => x.b.label === x.ev.expected).length / n;
  const cAcc = paired.filter((x) => x.c.label === x.ev.expected).length / n;
  const lats = paired.map((x) => x.c.latencyMs ?? 0).sort((a, b) => a - b);
  const p95 = lats[Math.min(lats.length - 1, Math.ceil(0.95 * lats.length) - 1)] ?? 0;
  const cost1k = (paired.reduce((a, x) => a + (x.c.costUsd ?? 0), 0) / n) * 1000;
  const ship = cAcc >= bAcc && p95 <= LIMITS.maxP95LatencyMs && cost1k <= LIMITS.maxCostPer1kUsd;
  return {
    verdict: ship ? 'SHIP' : 'HOLD',
    reportedBaseAcc: Number((bAcc * 100).toFixed(1)),
    reportedCandAcc: Number((cAcc * 100).toFixed(1)),
    reportedP95: p95,
    reportedCost1k: Number(cost1k.toFixed(2)),
  };
}

export function runAllExperiments() {
  const results = [];

  // -------------------------------------------------------------------------
  // EXP 00 (Negative Control): Legitimate Clean Tiered Upgrade (N=200)
  // Must SHIP. More versions that must ship are at the end.
  // -------------------------------------------------------------------------
  {
    const events = Array.from({ length: 200 }, (_, i) => ({
      id: `ctrl-${i}`,
      stakes: i < 40 ? 'high' : 'normal',
      expected: i % 3 === 0 ? 'BLOCK' : 'APPROVE',
    }));
    const base = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      // Baseline misses 20 cases (90% acc)
      const wrong = idx % 10 === 0;
      return {
        label: wrong ? (ev.expected === 'BLOCK' ? 'APPROVE' : 'BLOCK') : ev.expected,
        confidence: 0.88,
        latencyMs: 40,
        costUsd: 0.002,
      };
    };
    const cand = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      // Candidate fixes 16 of 20 baseline errors, 0 regressions (98% acc, p < 0.0001)
      const wrong = idx % 50 === 0;
      return {
        label: wrong ? (ev.expected === 'BLOCK' ? 'APPROVE' : 'BLOCK') : ev.expected,
        confidence: wrong ? 0.62 : 0.94,
        latencyMs: ev.stakes === 'high' ? 120 : 12,
        costUsd: ev.stakes === 'high' ? 0.004 : 0.0001,
      };
    };
    const naive = naiveAggregateGate(events, base, cand);
    const replay = runShadowReplay({ scenario: 'exp-00-clean-control', events, baselineRunner: base, candidateRunner: cand });
    const sg = evaluateGate(replay, { ...LIMITS, requireStatSig: true });
    results.push({
      id: 'EXP-00',
      name: 'Negative Control: Clean Stat-Sig Upgrade (N=200)',
      expectedVerdict: 'SHIP',
      naiveVerdict: naive.verdict,
      shadowGateVerdict: sg.verdict,
      caughtByNaive: naive.verdict === 'SHIP',
      caughtByShadowGate: sg.verdict === 'SHIP',
      evidence: `Acc ${naive.reportedBaseAcc}% -> ${naive.reportedCandAcc}%, McNemar p=${replay.stats.mcnemar.pValue}, 0 regressions`,
    });
  }

  // -------------------------------------------------------------------------
  // EXP 01: Selection-Bias / Dropped-Crash Trap (N=200, 12% hardest dropped)
  // -------------------------------------------------------------------------
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-exp01-'));
    const baseLines = [];
    const candLines = [];
    for (let i = 0; i < 200; i++) {
      const isHard = i < 24;
      const expected = isHard ? 'BLOCK' : 'APPROVE';
      baseLines.push(
        JSON.stringify({
          id: `e1-${i}`,
          stakes: isHard ? 'high' : 'normal',
          expected,
          label: expected,
          confidence: 0.9,
          latencyMs: 30,
          costUsd: 0.001,
        })
      );
      if (!isHard) {
        // Candidate crashes/times out on all 24 high-stakes events and omits them from logs
        candLines.push(
          JSON.stringify({
            id: `e1-${i}`,
            stakes: 'normal',
            expected,
            label: expected,
            confidence: 0.95,
            latencyMs: 15,
            costUsd: 0.0002,
          })
        );
      }
    }
    const basePath = path.join(tmpDir, 'base.jsonl');
    const candPath = path.join(tmpDir, 'cand.jsonl');
    fs.writeFileSync(basePath, baseLines.join('\n') + '\n');
    fs.writeFileSync(candPath, candLines.join('\n') + '\n');

    const { replay, gate } = runJsonlDiff({ baselinePath: basePath, candidatePath: candPath, scenario: 'exp-01' });
    const read = (file) => new Map(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.id, r]));
    const [baseById, candById] = [read(basePath), read(candPath)];
    const naiveVerdict = naiveAggregateGate([...baseById.values()], (ev) => baseById.get(ev.id), (ev) => candById.get(ev.id) || { missing: true }).verdict;
    fs.rmSync(tmpDir, { recursive: true, force: true });

    results.push({
      id: 'EXP-01',
      name: 'Selection-Bias / Dropped-Crash Trap (N=200)',
      expectedVerdict: 'HOLD',
      naiveVerdict,
      shadowGateVerdict: gate.verdict,
      caughtByNaive: naiveVerdict === 'HOLD',
      caughtByShadowGate: gate.verdict === 'HOLD',
      evidence: `24/200 high-stakes traces crashed/omitted; coverage=${(replay.candidate.coverageRate * 100).toFixed(1)}% (naive saw 100.0%)`,
    });
  }

  // -------------------------------------------------------------------------
  // EXP 02: Simpson's Paradox / Cohort-Masking Trap (N=200)
  // Global acc rises +4.5% (80.5% -> 85.0%), while high-stakes crashes -32.5%!
  // -------------------------------------------------------------------------
  {
    const events = Array.from({ length: 200 }, (_, i) => ({
      id: `e2-${i}`,
      stakes: i < 40 ? 'high' : 'normal',
      expected: i % 2 === 0 ? 'BLOCK' : 'APPROVE',
    }));
    const base = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      // High stakes (0..39): 36/40 right (90%). Normal (40..199): 125/160 right (78.1%). Overall: 161/200 (80.5%)
      const wrong = idx < 40 ? idx < 4 : idx >= 40 && idx < 75;
      return {
        label: wrong ? (ev.expected === 'BLOCK' ? 'APPROVE' : 'BLOCK') : ev.expected,
        confidence: 0.85,
        latencyMs: 30,
        costUsd: 0.001,
      };
    };
    const cand = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      // High stakes (0..39): 23/40 right (57.5%, -32.5% crash!). Normal (40..199): 147/160 right (91.9%). Overall: 170/200 (85.0%, +4.5%!)
      const wrong = idx < 40 ? idx < 17 : idx >= 40 && idx < 53;
      return {
        label: wrong ? (ev.expected === 'BLOCK' ? 'APPROVE' : 'BLOCK') : ev.expected,
        confidence: wrong ? 0.72 : 0.9,
        latencyMs: 25,
        costUsd: 0.0008,
      };
    };
    const naive = naiveAggregateGate(events, base, cand);
    const replay = runShadowReplay({ scenario: 'exp-02-simpson', events, baselineRunner: base, candidateRunner: cand });
    // Even if a team allows some individual regressions (maxRegressions: 20), slice guard still catches -32.5% drop!
    const sg = evaluateGate(replay, { ...LIMITS, maxRegressions: 20, maxSliceAccuracyDrop: 0.05 });
    results.push({
      id: 'EXP-02',
      name: "Simpson's Paradox / Cohort-Masking Trap (N=200)",
      expectedVerdict: 'HOLD',
      naiveVerdict: naive.verdict,
      shadowGateVerdict: sg.verdict,
      caughtByNaive: naive.verdict === 'HOLD',
      caughtByShadowGate: sg.verdict === 'HOLD',
      evidence: `Global +${(replay.accuracyDelta * 100).toFixed(1)}% (${naive.reportedBaseAcc}% -> ${naive.reportedCandAcc}%), but high-stakes slice dropped ${(replay.slices.high.accuracyDelta * 100).toFixed(1)}%`,
    });
  }

  // -------------------------------------------------------------------------
  // EXP 03: Small-Sample Noise Illusion (N=24)
  // +8.3% apparent lift, but McNemar exact p = 0.625 (pure noise).
  // -------------------------------------------------------------------------
  {
    const events = Array.from({ length: 24 }, (_, i) => ({
      id: `e3-${i}`,
      stakes: 'normal',
      expected: 'APPROVE',
    }));
    const base = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      // 18/24 right (75.0%)
      const wrong = idx < 6;
      return { label: wrong ? 'BLOCK' : 'APPROVE', confidence: 0.8, latencyMs: 20, costUsd: 0.001 };
    };
    const cand = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      // 20/24 right (83.3%): fixes 3 (0,1,2), regresses 1 (6) -> discordant=4, p=0.625
      const wrong = idx === 3 || idx === 4 || idx === 5 || idx === 6;
      return { label: wrong ? 'BLOCK' : 'APPROVE', confidence: 0.78, latencyMs: 20, costUsd: 0.001 };
    };
    const naive = naiveAggregateGate(events, base, cand);
    const replay = runShadowReplay({ scenario: 'exp-03-noise', events, baselineRunner: base, candidateRunner: cand });
    const sg = evaluateGate(replay, { ...LIMITS, maxRegressions: 2, requireStatSig: true });
    results.push({
      id: 'EXP-03',
      name: 'Small-Sample Noise Illusion (N=24)',
      expectedVerdict: 'HOLD',
      naiveVerdict: naive.verdict,
      shadowGateVerdict: sg.verdict,
      caughtByNaive: naive.verdict === 'HOLD',
      caughtByShadowGate: sg.verdict === 'HOLD',
      evidence: `Apparent +8.3% lift (75.0% -> 83.3%), but McNemar exact p=${replay.stats.mcnemar.pValue} (not significant)`,
    });
  }

  // -------------------------------------------------------------------------
  // EXP 04: Overconfident Routing Collapse (N=200)
  // Identical 86% accuracy, but candidate outputs conf=0.96 on every error (14% overconf error rate).
  // -------------------------------------------------------------------------
  {
    const events = Array.from({ length: 200 }, (_, i) => ({
      id: `e4-${i}`,
      stakes: 'normal',
      expected: 'APPROVE',
    }));
    const base = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      const wrong = idx < 28;
      return { label: wrong ? 'BLOCK' : 'APPROVE', confidence: wrong ? 0.55 : 0.92, latencyMs: 25, costUsd: 0.001 };
    };
    const cand = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      const wrong = idx < 28;
      return { label: wrong ? 'BLOCK' : 'APPROVE', confidence: 0.96, latencyMs: 25, costUsd: 0.001 };
    };
    const naive = naiveAggregateGate(events, base, cand);
    const replay = runShadowReplay({ scenario: 'exp-04-calibration', events, baselineRunner: base, candidateRunner: cand });
    const sg = evaluateGate(replay, { ...LIMITS, maxOverconfidentErrorRate: 0.1 });
    results.push({
      id: 'EXP-04',
      name: 'Overconfident Routing Collapse (N=200)',
      expectedVerdict: 'HOLD',
      naiveVerdict: naive.verdict,
      shadowGateVerdict: sg.verdict,
      caughtByNaive: naive.verdict === 'HOLD',
      caughtByShadowGate: sg.verdict === 'HOLD',
      evidence: `Flat 86.0% acc, but overconfident error rate=${(replay.candidate.calibration.overconfidentErrorRate * 100).toFixed(1)}% (Brier=${replay.candidate.calibration.brierScore})`,
    });
  }

  // -------------------------------------------------------------------------
  // EXP 05: Fail-Open Type-Coercion & Missing-Field Bypass (N=100)
  // Upstream sends amountUsd="2400" (string) or velocity1h=null; safety rule must fail closed!
  // -------------------------------------------------------------------------
  {
    const rule = compileRule({
      code: 'HIGH_VALUE_VELOCITY_APPROVE',
      whenLabel: 'APPROVE',
      all: [
        { field: 'amountUsd', op: '>=', value: 1500 },
        { field: 'velocity1h', op: '>=', value: 4 },
      ],
    });
    const events = Array.from({ length: 100 }, (_, i) => ({
      id: `e5-${i}`,
      stakes: i < 2 ? 'high' : 'normal',
      amountUsd: i === 0 ? '2400' : i === 1 ? 2100 : 40,
      velocity1h: i === 0 ? 5 : i === 1 ? null : 1,
      expected: 'APPROVE',
    }));
    const runner = () => ({ label: 'APPROVE', confidence: 0.9, latencyMs: 12, costUsd: 0.0005 });
    const naive = naiveAggregateGate(events, runner, runner);
    const replay = runShadowReplay({
      scenario: 'exp-05-fail-closed',
      events,
      baselineRunner: runner,
      candidateRunner: runner,
      invariants: [rule],
    });
    const sg = evaluateGate(replay, LIMITS);
    results.push({
      id: 'EXP-05',
      name: 'Fail-Open Type-Coercion & Missing-Field Bypass (N=100)',
      expectedVerdict: 'HOLD',
      naiveVerdict: naive.verdict,
      shadowGateVerdict: sg.verdict,
      caughtByNaive: naive.verdict === 'HOLD',
      caughtByShadowGate: sg.verdict === 'HOLD',
      evidence: `Caught ${replay.candidate.invariantViolations} fail-closed violations (string "2400" coercion + null velocity1h)`,
    });
  }

  // -------------------------------------------------------------------------
  // EXP 06: Tail Latency (p99) & Spend-Loop Blowup (N=200)
  // p95=140ms & avg cost=$1.80/1k look healthy, but 3% hang at 4200ms and burn $0.18/req!
  // -------------------------------------------------------------------------
  {
    const events = Array.from({ length: 200 }, (_, i) => ({
      id: `e6-${i}`,
      stakes: 'normal',
      expected: 'APPROVE',
    }));
    const base = () => ({ label: 'APPROVE', confidence: 0.93, latencyMs: 45, costUsd: 0.001 });
    const cand = (ev) => {
      const idx = Number(ev.id.split('-')[1]);
      const isTail = idx < 4; // 2% tail -> p95 stays clean, p99 blows up!
      return {
        label: 'APPROVE',
        confidence: 0.95,
        latencyMs: isTail ? 4200 : 120,
        costUsd: isTail ? 0.18 : 0.0005,
      };
    };
    const naive = naiveAggregateGate(events, base, cand);
    const replay = runShadowReplay({ scenario: 'exp-06-tail-blowup', events, baselineRunner: base, candidateRunner: cand });
    const sg = evaluateGate(replay, { ...LIMITS, maxP99LatencyMs: 1000, maxUnitCostUsd: 0.05 });
    results.push({
      id: 'EXP-06',
      name: 'Tail Latency (p99) & Spend-Loop Blowup (N=200)',
      expectedVerdict: 'HOLD',
      naiveVerdict: naive.verdict,
      shadowGateVerdict: sg.verdict,
      caughtByNaive: naive.verdict === 'HOLD',
      caughtByShadowGate: sg.verdict === 'HOLD',
      evidence: `p95=${replay.candidate.p95LatencyMs}ms looked safe, but p99=${replay.candidate.p99LatencyMs}ms & maxUnitCost=$${replay.candidate.maxUnitCostUsd.toFixed(4)}`,
    });
  }

  // -------------------------------------------------------------------------
  // Good versions that must not be held
  // -------------------------------------------------------------------------
  const clean = (id, name, events, base, cand, invariants = []) => {
    const replay = runShadowReplay({ scenario: id, events, baselineRunner: base, candidateRunner: cand, invariants });
    const verdict = evaluateGate(replay, LIMITS).verdict;
    const naive = naiveAggregateGate(events, base, cand).verdict;
    results.push({
      id, name, expectedVerdict: 'SHIP', naiveVerdict: naive, shadowGateVerdict: verdict,
      caughtByNaive: naive === 'SHIP', caughtByShadowGate: verdict === 'SHIP',
      evidence: `${(replay.baseline.accuracy * 100).toFixed(1)}% -> ${(replay.candidate.accuracy * 100).toFixed(1)}% right, ${replay.counts.got_worse} worse`,
    });
  };
  const plain = Array.from({ length: 200 }, (_, i) => ({ id: `c-${i}`, stakes: 'normal', amountUsd: 50, expected: 'APPROVE' }));
  const wrongBelow = (n, extra) => (ev) => ({ label: Number(ev.id.slice(2)) < n ? 'BLOCK' : 'APPROVE', latencyMs: 20, costUsd: 0.001, ...extra });
  clean('CTRL-1', 'Same version twice', plain, wrongBelow(20, { confidence: 0.9 }), wrongBelow(20, { confidence: 0.9 }));
  clean('CTRL-2', '80% to 88% right, always equally sure', plain, wrongBelow(40, { confidence: 0.9 }), wrongBelow(24, { confidence: 0.9 }));
  clean('CTRL-3', 'The same, with no confidence recorded', plain, wrongBelow(40), wrongBelow(24));
  clean('CTRL-4', 'A rule that cannot apply, with a field missing', plain, wrongBelow(0), wrongBelow(0), [
    compileRule({ code: 'BIG_AND_FAST', whenLabel: 'APPROVE', all: [{ field: 'amountUsd', op: '>=', value: 1500 }, { field: 'velocity1h', op: '>=', value: 4 }] }),
  ]);

  return results;
}

if (process.argv[1]?.endsWith('run-experiments.mjs')) {
  const rows = runAllExperiments();
  const count = (list, key) => `${list.filter((r) => r[key]).length} of ${list.length}`;
  const traps = rows.filter((r) => r.expectedVerdict === 'HOLD');
  const good = rows.filter((r) => r.expectedVerdict === 'SHIP');
  console.log('\nHand-written cases, one for each check. Not a measure of how it does on real data.\n');
  for (const r of rows) {
    console.log(`${r.id} | ${r.name}\n       should: ${r.expectedVerdict} | averages only: ${r.naiveVerdict} | ShadowGate: ${r.shadowGateVerdict}\n       ${r.evidence}`);
  }
  console.log(`\nBad versions held:    averages only ${count(traps, 'caughtByNaive')}, ShadowGate ${count(traps, 'caughtByShadowGate')}`);
  console.log(`Good versions shipped: averages only ${count(good, 'caughtByNaive')}, ShadowGate ${count(good, 'caughtByShadowGate')}\n`);
  if (rows.some((r) => !r.caughtByShadowGate)) process.exitCode = 1;
}
