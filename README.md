# ShadowGate

**Local-first shadow-eval, tiered escalation, and human-in-the-loop CI rollout gate for production AI/ML systems.**

Zero runtime dependencies. Runs 100% offline in under 2 seconds.

## Controlled Adversarial Benchmark (`0/6` → `6/6` Traps Caught)

Naive aggregate shadow-eval scripts (checking global accuracy, p95 latency, and mean cost) miss six classic production ML failure modes. Run the reproducible controlled benchmark (`1,124` paired traces, offline in <1s):

```bash
node benchmarks/run-experiments.mjs
```

| Trap | Naive Aggregate Gate | ShadowGate v1.0 |
|---|---:|---:|
| Negative Control: Clean stat-sig upgrade (`N=200`) | `SHIP` | **`SHIP`** (0% false positive) |
| EXP-01 · Selection-Bias / Dropped-Crash traces (12% omitted) | `SHIP` | **`HOLD`** (`88.0%` coverage) |
| EXP-02 · Simpson's Paradox (`+4.5%` global, `-32.5%` high-stakes) | `SHIP` | **`HOLD`** (slice guard) |
| EXP-03 · Small-Sample Noise (`+8.3%` lift, McNemar `p=0.625`) | `SHIP` | **`HOLD`** (paired stats) |
| EXP-04 · Overconfident Routing Collapse (`14%` conf≥0.85 errors) | `SHIP` | **`HOLD`** (calibration gate) |
| EXP-05 · Fail-Open Type Coercion / Null Telemetry Bypass | `SHIP` | **`HOLD`** (fail-closed rules) |
| EXP-06 · Tail Latency `p99=4200ms` & `$0.18` Spend-Loop Blowup | `SHIP` | **`HOLD`** (p99 + unit-cost gate) |

Full experimental write-up: [EXPERIMENTS.md](EXPERIMENTS.md).

## Why ShadowGate exists

Across hundreds of real-world production ML systems (Stripe Radar, DoorDash, Instacart, PayPal, Airbnb, LinkedIn, Netflix, Honeycomb, Microsoft), teams rarely ship a raw model straight to users. Four operational patterns separate production reliability from demos:

1. **Tiered Escalation (`heuristic → fast model → frontier → human`)** — handle clear cases at near-zero cost, escalate only uncertain, high-stakes, or invariant-failing events.
2. **Shadow-Mode Counterfactual Replay** — run candidates silently alongside the live baseline on recorded traces to catch silent regressions before users see them.
3. **World-State Dissonance & Safety Invariants** — enforce deterministic checks where model belief contradicts physical or operational reality (e.g., posted store hours vs. consecutive driver cancellations, unverified destructive incident actions).
4. **Expert Override → Permanent CI Fixture** — every human correction locks into a JSONL regression fixture that blocks future deploys if it ever breaks again.

## 30-Second Quickstart

```bash
# 1. Run the offline unit & integration test suite
npm test

# 2. Diff ANY two JSONL trace exports (Python, Go, Node, etc.) with declarative JSON rules & CI policy
node bin/shadowgate.mjs diff --baseline examples/baseline.jsonl --candidate examples/candidate-good.jsonl --rules examples/rules.json --policy examples/policy.json
node bin/shadowgate.mjs diff --baseline examples/baseline.jsonl --candidate examples/candidate-bad.jsonl --rules examples/rules.json --policy examples/policy.json --report diff-report.html

# 3. Run all 3 built-in real-world replay scenarios (safe tiered router vs regressed candidate)
npm run demo

# 3. Run a CI rollout gate check (exits 0 on SHIP, 1 on HOLD)
node bin/shadowgate.mjs check --scenario fraud-radar --mode safe
node bin/shadowgate.mjs check --scenario fraud-radar --mode regressed

# 4. Lock a human override as a permanent CI regression fixture
node bin/shadowgate.mjs override --scenario fraud-radar --id tx-107 --expect REVIEW --rationale "Step-up auth for loyal account"

# 5. Launch the local interactive triage UI (click to inspect traces & lock fixtures live)
npm run ui
```

## Built-in Production Replay Scenarios

| Scenario | Production Pattern | What the Gate Catches |
|---|---|---|
| `fraud-radar` | Stripe Radar · Uber RADAR · PayPal Shadow CI | Loyal-customer auto-block (`TRUSTED_CUSTOMER_AUTO_BLOCK`) & high-velocity auto-approve (`HIGH_VALUE_RISKY_APPROVE`) while saving >75% vs all-frontier routing |
| `store-dissonance` | DoorDash Store-Open · Instacart Availability · Swiggy Dissonance | `WORLD_STATE_DISSONANCE` when posted hours say `OPEN` despite 3+ driver cancels or 1,240m GPS/address mismatch |
| `incident-triage` | Microsoft Cloud Incident LLM · Honeycomb · Airbnb Support | `UNVERIFIED_DESTRUCTIVE_REMEDIATION` and `SEV1_AUTO_CLOSED` guardrails |

## Architecture

- `src/router.mjs` — Tiered escalation router with cumulative latency/cost tracking and escalation trail.
- `src/invariants.mjs` — Pure domain invariant & world-state dissonance library.
- `src/replay.mjs` — Shadow-replay & counterfactual diff engine comparing live baseline vs. candidate + locked fixtures.
- `src/gate.mjs` — Explicit `SHIP` / `HOLD` / `ESCALATE` policy gate with CI exit codes.
- `src/fixtures.mjs` — JSONL store turning expert overrides into permanent regression tests.
- `src/jsonl.mjs` — Language-agnostic JSONL trace loader, declarative JSON rule compiler, and `shadowgate diff` runner.
- `src/report.mjs` — Self-contained single-screen Daylight visual triage UI.
