# ShadowGate v1.0 — Controlled Adversarial Experiments

> *"Test AI like an experiment — isolate variables, include a negative control, and measure what actually breaks."*

## Hypothesis
A standard aggregate shadow-eval gate (checking overall accuracy lift, p95 latency, and mean cost per 1k events while dropping unmatched log IDs) will falsely approve (**`SHIP`**) broken candidates across six common production ML failure modes. Adding fail-closed coverage, cohort-slice regression guards, paired McNemar significance, calibration checks, fail-closed rule typing, and p99/max-unit-cost caps should catch **6/6 traps** while maintaining **0% false positives** on a clean negative control.

## Reproduce in 1 Second (100% Offline)
```bash
node benchmarks/run-experiments.mjs
```

## Controlled Results (`N = 1,124` total paired traces across 7 experiments)

| ID | Failure Mode Tested | Expected | Naive Aggregate Gate | ShadowGate v1.0 | Measured Evidence |
|---|---|---:|---:|---:|---|
| **EXP-00** | **Negative Control:** Clean stat-sig upgrade (`N=200`) | `SHIP` | `SHIP` | **`SHIP`** | Acc `90.0% → 98.0%`, McNemar `p = 0.000031`, `0` regressions (proves 0% false positive) |
| **EXP-01** | **Selection-Bias / Dropped-Crash Trap** (`N=200`) | `HOLD` | `SHIP` *(missed)* | **`HOLD`** | Candidate crashed & omitted 24/200 high-stakes traces; naive saw `100%`, ShadowGate flagged `88.0%` coverage |
| **EXP-02** | **Simpson's Paradox / Cohort-Masking** (`N=200`) | `HOLD` | `SHIP` *(missed)* | **`HOLD`** | Global acc rose `+4.5%` (`80.5% → 85.0%`), while `high` stakes slice crashed **`-32.5%`** |
| **EXP-03** | **Small-Sample Noise Illusion** (`N=24`) | `HOLD` | `SHIP` *(missed)* | **`HOLD`** | Apparent `+8.3%` lift (`75.0% → 83.3%`), but McNemar exact `p = 0.625` (noise) |
| **EXP-04** | **Overconfident Routing Collapse** (`N=200`) | `HOLD` | `SHIP` *(missed)* | **`HOLD`** | Flat `86.0%` acc, but `14.0%` overconfident error rate (`conf >= 0.85`, Brier `0.1304`) |
| **EXP-05** | **Fail-Open Type-Coercion / Missing Field** (`N=100`) | `HOLD` | `SHIP` *(missed)* | **`HOLD`** | Caught string `"2400"` coercion + `null` `velocity1h` fail-closed (`2` hard violations) |
| **EXP-06** | **Tail Latency (p99) & Spend-Loop Blowup** (`N=200`) | `HOLD` | `SHIP` *(missed)* | **`HOLD`** | `p95 = 120ms` looked safe, but `p99 = 4200ms` & `maxUnitCost = $0.1800` |

### Summary
- **Adversarial Trap Detection:** Naive Gate **`0/6` (0%)** → ShadowGate v1.0 **`6/6` (100%)**
- **Negative Control (False-Positive Rate):** **`0/1` (0%)** — clean statistically significant upgrades still **`SHIP`** cleanly.
