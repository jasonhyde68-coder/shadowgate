# Hand-written cases

**What this shows:** each check does what it is for, and good versions get through.

**What it does not show:** how often ShadowGate is right on real data. The cases were written by the people who wrote the checks. The gate it is compared with looks only at averages and has none of these checks, so that it misses all six says little about other tools.

Both gates get the same limits for speed and cost: 250 ms (p95) and $5.00 per 1,000 cases.

```bash
npm run experiments
```

## Bad versions: they have to be held

| Case | What is wrong | Averages only | ShadowGate | Settings that differ from the usual |
|---|---|---|---|---|
| EXP-01 | 24 of 200 cases are missing, all important | SHIP | HOLD | none |
| EXP-02 | 80.5% to 85.0% right overall, but important cases drop by 32.5 points | SHIP | HOLD | `maxRegressions: 20` |
| EXP-03 | 75.0% to 83.3% right on 24 cases, which can be chance (p = 0.625) | SHIP | HOLD | `maxRegressions: 2`, `requireStatSig: true` |
| EXP-04 | As many mistakes as before, but now it is sure of them | SHIP | HOLD | `maxOverconfidentErrorRate: 0.1` |
| EXP-05 | An amount sent as text, and a missing field | SHIP | HOLD | none |
| EXP-06 | 4 of 200 cases take 4.2 seconds and cost $0.18 each | SHIP | HOLD | `maxP99LatencyMs: 1000`, `maxUnitCostUsd: 0.05` |

EXP-02 and EXP-03 allow some cases to get worse, so that the check they are about has to do the work. With the usual settings, a case that got worse holds or goes to a person.

`requireStatSig` is off unless you turn it on.

## Good versions: they have to ship

| Case | What it is | ShadowGate |
|---|---|---|
| EXP-00 | 90% to 98% right, nothing worse, `requireStatSig: true` | SHIP |
| CTRL-1 | The same version twice | SHIP |
| CTRL-2 | 80% to 88% right, always equally sure | SHIP |
| CTRL-3 | The same, with no confidence recorded | SHIP |
| CTRL-4 | A rule that cannot apply, with one of its fields missing | SHIP |

The first version called 1.0 held CTRL-2, CTRL-3 and CTRL-4. Five cases are too few to state a rate of false alarms.
