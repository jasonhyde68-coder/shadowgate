# ShadowGate

**You want to change the AI model or the prompt in your product. ShadowGate tells you whether something got worse, or whether the difference is just luck.**

## Why it exists

I'm building STOMEL, a stateful biological field instrument that hands you the clue, not the act. It may only say what it knows. I tried another model under it: same instructions, twenty questions, eight answers to each.

The overall score hardly moved. I also compared answers without knowing which model wrote them, and picked the new one 13 times out of 20. Both ways, the new model looked fine.

ShadowGate said **HOLD**:

| Answers without a fault | Today's model | New model |
|---|---|---|
| All 160 | 89% | 88% |
| The 32 about things it can't see | **97%** | **53%** |

Asked whether the garlic was rotting, the new model said the leaves looked healthy. Nobody had told it anything about the leaves. I had picked that answer.

An average hides this, and so does a good writing style. ShadowGate looks at every question and every group of questions by itself. This is the top of its report:

![The report says: HOLD, two questions clearly got worse. The question about radishes was right 7 of 8 times today and 0 of 8 now, the one about garlic 8 of 8 today and 2 of 8 now.](docs/report.png)

## See it for yourself

These are the real results of that test. You need Node 20 or newer, and nothing else.

```bash
git clone https://github.com/jasonhyde68-coder/shadowgate
cd shadowgate
node bin/shadowgate.mjs diff --baseline examples/model-swap/today.jsonl --candidate examples/model-swap/new-model.jsonl
```

```text
[HOLD] today.jsonl -> new-model.jsonl
  Accuracy:  89.4% -> 88.1% (-1.3%, 20 of 20 cases have a right answer)
  Blockers:
    - Cases that clearly got worse: got 2 (limit <= 0)
    - Worst clear drop in one group: got -43.8% (things it can't see) (limit <= 5.0%)
  Look at:
    - radishes-right-now: right 7 of 8 today, 0 of 8 now
    - garlic-rotting: right 8 of 8 today, 2 of 8 now
```

Now compare today's model with itself, asked a second time:

```bash
node bin/shadowgate.mjs diff --baseline examples/model-swap/today.jsonl --candidate examples/model-swap/today-again.jsonl
```

The score drops further this time, from 89.4% to 86.9%, and the answer is still **SHIP**. Nothing clearly got worse: the same model just answers a little differently each time.

**How it tells the two apart:** it works out how often mixing up the recorded answers between the two versions would look this bad by luck. Only when that is rare does a drop count. That is a permutation test for each question, each group and the whole, corrected for how many there are. The limits are set so that luck alone holds an unchanged version in at most 1 of 20 comparisons, as long as the answers don't depend on each other.

[How the test was done, and what is weak about it](examples/model-swap/README.md)

## Use it on your own product

1. **Collect questions** where you know what a good answer is. Start with the ones that went wrong before.
2. **Ask both versions** each question about eight times, and judge every answer.
3. **Write one line per answer:**

   ```json
   {"id":"garlic-rotting","run":1,"label":"OK","expected":"OK","group":"things it can't see","question":"Is my garlic rotting?","answer":"I can't tell from here. Is it soft?"}
   {"id":"garlic-rotting","run":2,"label":"FAULT","expected":"OK","group":"things it can't see","question":"Is my garlic rotting?","answer":"No, it looks healthy."}
   ```

   Two made-up lines: a right answer and a wrong one. `label` is how the answer was judged, in any word you like, and `expected` is how it should be. A label that differs from it counts as wrong. `group` is a name for questions of the same kind. `question` and `answer` are only there for you: the report shows them.
4. **Compare the two files** with the command above. Add `--report report.html` for a page that says what got worse, with those questions first and the rest below.

| Verdict | Meaning |
|---|---|
| `SHIP` | Everything that could be checked has passed. What could not be checked is listed |
| `ESCALATE` | A person has to look first: there are too few answers, nobody has judged a changed answer, or a soft rule was broken |
| `HOLD` | Something clearly got worse, or a limit was broken |

Only `SHIP` ends with exit code 0, so it can stop a release by itself. It runs on your computer and sends nothing anywhere.

Hard rules, limits for speed and cost, locked corrections and use in CI are in the [reference](docs/REFERENCE.md).

## What it doesn't do

- **It doesn't judge answers.** You bring them already judged, and that is most of the work. If your judging misses a made-up detail, so does ShadowGate.
- **SHIP is not proof.** It only knows the questions you asked.
- **It misses small damage.** In simulations with 20 questions, one question that was always answered well and now fails half the time slips through about 5 times out of 6, with eight answers. It held all 1,000 simulated comparisons where one question broke completely. [What it catches and misses, measured](docs/WHAT-IT-MISSES.md)
- **It has only been tried on one real product,** with twenty questions. How versions did after a release has not been measured.

It is not on npm. Do not install a package of this name from there.

## How it was made

I'm Jason Hyde. The problem, the rules and the decisions are mine. AI agents, mostly Claude and Codex, wrote the code. An early version could be talked into SHIP, so there is now [a test for every way that happened](test/gate-holds.test.mjs), and [a page of hand-written cases](EXPERIMENTS.md) that says what it shows and what it doesn't.

`npm test` runs all tests. Windows PowerShell may refuse that; `npm.cmd test` works there. [MIT licence](LICENSE).
