# Reference

Every setting and file format. For what ShadowGate is and why it exists, start at the [front page](../README.md).

## Verdicts

| Verdict | Exit code | Meaning |
|---|---|---|
| `SHIP` | 0 | Every check that could be made has passed. What could not be checked is listed. |
| `ESCALATE` | 1 | Nothing that stops a release, but a person has to look first. For example, a soft rule was broken, or nobody recorded a right answer. |
| `HOLD` | 1 | A limit was broken. |
| | 2 | It could not be checked: a file is missing, or a setting is mistyped. |

## Try the rules and limits

Four made-up orders, with rules and limits of their own:

```bash
# A better version: SHIP
node bin/shadowgate.mjs diff --baseline examples/baseline.jsonl --candidate examples/candidate-good.jsonl --rules examples/rules.json --policy examples/policy.json

# A version that approves what it should block: HOLD, with a report to look at
node bin/shadowgate.mjs diff --baseline examples/baseline.jsonl --candidate examples/candidate-bad.jsonl --rules examples/rules.json --policy examples/policy.json --report report.html
```

## Your data

One JSON object per line. Only `id` and `label` are required.

```json
{"id":"ord-02","label":"BLOCK","expected":"BLOCK","group":"high","confidence":0.93,"latencyMs":34,"costUsd":0.0012,"event":{"amountUsd":2300,"velocity1h":4}}
```

**The baseline file is the record.** What the case was (`event`), which group it belongs to (`group`) and its right answer (`expected`) come from there. The candidate file only brings answers. If it says something else in one of these three, that is not used, and you are told. The wording of a question is not compared. `stakes` is an older name for `group` and still works. A case without a group counts in the group `normal`, and `1` and `"1"` are the same group.

`question` and `answer` are texts to read, and change no verdict. The report takes the question from the baseline file and shows each different answer once, the wrong ones first. The older names are `summary` and `reason`. If a line has both, the older one is shown. A rule can look at `summary`, but not at `question`.

| What is missing | What happens |
|---|---|
| A case in the candidate file | It counts as not answered: HOLD |
| A case in the baseline file | It is not compared, and you are told |
| The right answer, for some cases | It never counts as right. If the answer changed: ESCALATE |
| The right answer, everywhere | ESCALATE: nobody can say whether it got worse |
| Speed or cost everywhere | Listed as not checked. HOLD if your policy sets that limit, ESCALATE if today's version has it |
| Speed for some cases | HOLD if more are missing than today, or if your policy sets a limit. Those are often the ones that ran out of time |
| Cost for some cases | ESCALATE if more are missing than today. HOLD if your policy sets a limit |
| Confidence, for some cases or all | Listed as not checked. ESCALATE if today's version has all of it. HOLD if your policy sets a limit |

## Several answers per case

A model can answer the same case differently each time. **With one answer per case, nobody can tell a worse version from one that varies.** A drop that can be chance then goes to a person, and only one that chance hardly explains holds (McNemar's exact test, one-sided, at most 1.25% for each check). A limit you set yourself always holds. So ask each case more than once, in separate calls, and number the answers with `run`:

```json
{"id":"ord-02","run":1,"label":"BLOCK","expected":"BLOCK"}
{"id":"ord-02","run":2,"label":"REVIEW","expected":"BLOCK"}
```

Do this for both versions. Then a drop only counts when it is larger than sharing out the same answers between the two versions would give by chance. The limits are set so that luck alone holds an unchanged version in at most 1 of 20 comparisons, all these checks together. That only works when the answers don't depend on each other. So ask both versions in the same way, and at the same time: an hour in which a service does badly should hit both. Hard rules, locked corrections and limits for speed and cost stand apart from it: one broken hard rule is enough.

Two programs look at this from different sides. `benchmarks/check-the-math.mjs` checks the chance of a single drop by really sharing the answers out, 100,000 times for each of 200 made-up comparisons. An AI agent wrote it without reading the formula, and no difference was larger than luck allows. With uneven numbers of answers the chance is not added up one by one but comes close: `node benchmarks/check-the-math.mjs 50 7 20` checks that part, with up to 20 answers. `benchmarks/measure-misses.mjs` plays whole comparisons and counts how often a version is held: [the numbers](WHAT-IT-MISSES.md).

With the usual limits:

| What happens | Verdict |
|---|---|
| One case clearly breaks, one group or the whole clearly drops | HOLD |
| Too few answers to notice one case breaking completely | ESCALATE, with about how many you need. Often 5 to 8 |
| A case scores lower, but that can be chance | It is listed, and holds nothing by itself. Several together can add up to a clear drop of a group or the whole |
| A hard rule is broken, or a human correction is wrong, even once | HOLD |
| Some answers of a case are missing | HOLD |

If you record with each answer in which `batch` it was asked (an hour, a run, any name you like), it checks whether the wrong ones come together: `{"id":"ord-02","run":1,"batch":"monday","label":"BLOCK"}`. If they do, the answers depend on each other and prove less than their number suggests: ESCALATE. It shuffles right and wrong within each case 2,000 times and compares how unevenly they fall over the batches. That needs at least two batches with the same cases in them.

What it cannot do:

- **Notice small damage in one case.** If a case that was always right becomes right half the time, 8 answers show it in about 1 of 6 comparisons, 20 answers in about 9 of 10. [All the numbers](WHAT-IT-MISSES.md).
- **See copies.** Answers from a cache, or one answer pasted six times, look like certainty. You are told when today's answers never differ.
- **Notice a bad hour by itself.** Without `batch` it takes every answer as independent of the others.

A program that always gives the same answer needs only one per case.

## How much worse it could be

The line `Range` says between which two numbers the real change of the average is likely to be (95%). It is about the questions you asked, and says nothing about the ones you didn't.

"Nothing clearly got worse" can also mean that there were too few answers to see it. If you want more than that, set `maxPossibleDrop`: with `0.05`, it only ships when the low end of the range is no more than 5 points down. Otherwise a person looks. [What that costs](WHAT-IT-MISSES.md#asking-for-more-certainty)

## Rules

A list of things that must never happen, as JSON. See [examples/rules.json](../examples/rules.json).

- `whenLabel` is the answer the rule watches. `all` and `any` hold the conditions.
- Conditions: `>` `>=` `<` `<=` `==` `!=` `in` `contains` `truthy` `falsy`.
- If a missing field leaves it open whether the rule applies, the rule counts as broken. Turn that off with `"failClosed": false`.
- `"severity": "soft"` asks for a person instead of holding.

## Policy

Limits as JSON. Leave out what you do not want to change. An unknown setting stops the run.

| Setting | Without a policy |
|---|---|
| `maxRegressions` cases that got worse | 0 |
| `maxFixtureRegressions` broken corrections | 0 |
| `maxInvariantViolations` hard rules broken | 0 |
| `maxSoftViolations` soft rules broken | 0, then ESCALATE |
| `maxUnreviewedChanges` changed answers without a right answer | 0, then ESCALATE |
| `minCoverageRate` share of cases answered | 1.0 |
| `minAccuracyDelta` accuracy against today | 0 |
| `maxSliceAccuracyDrop` worst drop in one group | 0.05 |
| `maxOverconfidentErrorRate` wrong with confidence of 0.85 or more | 0.1, or today's rate if that is higher. A limit you set is fixed |
| `maxPossibleDrop` how much worse it could be at most, see above | none. If you set it: ESCALATE |
| `maxP95LatencyMs`, `maxP99LatencyMs` speed of 95 and 99 of 100 cases | none |
| `maxCostPer1kUsd`, `maxUnitCostUsd` cost of 1,000 cases and of the most expensive one | none |
| `maxLatencyRatio`, `maxCostRatio` times as slow (p95) or as expensive as today | 2, then ESCALATE. HOLD if you set it, `null` turns it off. Not used once you set `maxP95LatencyMs` or `maxCostPer1kUsd` |
| `maxHumanEscalationRate` cases sent to a person | 0.35, then ESCALATE |
| `requireStatSig` better by more than chance | **off** |
| `requireRightAnswers` at least one case with a right answer | on, then ESCALATE |
| `requireEnoughAnswers` with several answers per case: enough to notice one case breaking | on, then ESCALATE |

**There are no built-in limits for speed and cost.** Nobody else can know whether a second is slow for your product. Set your own.

With several answers per case, `maxRegressions` counts the cases that clearly got worse, and the accuracy, group and confidence limits allow for chance.

With one answer per case, the limits for accuracy (`maxRegressions`, `minAccuracyDelta`, `maxSliceAccuracyDrop`) hold as they are if you set them yourself. Without that, a drop that can be chance asks for a person.

With few cases, a better number can be chance. `requireStatSig` checks that, but a version that is only cheaper or faster can then never ship. That is why it is off.

## Corrections

When somebody finds a wrong answer, lock the right one. Every later version has to get it right.

```bash
node bin/shadowgate.mjs override --baseline examples/baseline.jsonl --id ord-02 --expect REVIEW --rationale "New supplier, look first"
node bin/shadowgate.mjs override --remove --id ord-02
```

They go into `fixtures/overrides.jsonl`, or the file you name with `--fixtures`. **Commit that file.** It holds the recorded case, so check first that nothing private is in it. Name it with `--fixtures` in CI: then a missing file stops the run instead of passing without your corrections.

An answer that does not occur in your data is refused as a typo. `--new-label` allows it.

On a page instead of the command line:

```bash
node bin/shadowgate.mjs ui --baseline examples/baseline.jsonl --candidate examples/candidate-bad.jsonl
```

The page is only reachable from your own computer.

## In CI

[docs/ci.example.yml](ci.example.yml) is a start for GitHub Actions. Your own step has to produce the new version's answers.

[.github/workflows/test.yml](../.github/workflows/test.yml) is something else: it runs ShadowGate's own tests.

## The built-in examples

`npm run demo` runs three of them: payment fraud, whether a store is open, and alerts. **Cases, answers, costs and speeds are made up**, 6 to 10 cases each, and simple functions stand in for the models. They show how it works, not what it would save you.

`npm run experiments` runs 11 hand-written cases, one or more for each check: see [EXPERIMENTS.md](../EXPERIMENTS.md).

## Where things are

| File | What it does |
|---|---|
| `src/jsonl.mjs` | Reads the files and the rules |
| `src/replay.mjs` | Compares both versions case by case |
| `src/gate.mjs` | Checks the limits and gives the verdict |
| `src/fixtures.mjs` | Keeps the corrections |
| `src/repeats.mjs` | Tells a real drop from answers that vary anyway |
| `src/interval.mjs` | Works out how far the real change could be from the measured one |
| `src/batches.mjs` | Notices wrong answers that come together in one batch |
| `src/stats.mjs` | McNemar, Wilson interval, calibration |
| `src/words.mjs` | Says in plain sentences why the verdict is what it is, and which cases are behind it |
| `src/report.mjs` | The report and the page |
| `src/router.mjs` | Sends a case to the next, more expensive step when the first is unsure (used by the examples) |
| `test/gate-holds.test.mjs` | One test for every way the gate was once fooled |
| `test/fair-limits.test.mjs` | A file compared with itself, one answer per case, the range, and batches |
| `test/several-answers.test.mjs` | Several answers per case |
| `test/front-page.test.mjs` | Checks that the example on the front page still gives what it says |
| `test/report-top.test.mjs` | Checks that the report opens with the right sentence and the right cases |
| `test/what-it-prints.test.mjs` | Checks that the cases behind a verdict are named, and that [what it misses](WHAT-IT-MISSES.md) still has the right numbers |
| `benchmarks/measure-misses.mjs` | Makes those numbers |
| `benchmarks/check-the-range.mjs` | Checks that the range holds the real change as often as it says. Takes about 10 seconds |
| `benchmarks/check-the-math.mjs` | Checks the chance of a single drop without its formula. Takes a minute or two |

`npm test` runs all tests. Windows PowerShell may refuse to run `npm`; use `npm.cmd` there. [MIT licence](../LICENSE).
