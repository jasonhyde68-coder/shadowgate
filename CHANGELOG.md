# What changed

## 0.3.0, 1 January 2027

**The number went down on purpose.** The versions before this one were called 1.0, 1.1 and 1.2. They were all made within a day and had been tried on one product, and a 1 in front says more than that. 1.0 can wait until it has held up on more than one.

A reviewer went through the code and found these:

- **A file compared with itself could be held for being slow or expensive.** The built-in limits (250 ms, 1,000 ms, $5.00 per 1,000 cases) fit few products that use a language model. They are gone. Without limits of your own, a version more than twice as slow or as expensive as today's goes to a person.
- **A file without a single right answer could ship.** Now it goes to a person: nobody can say whether anything got worse.
- **With one answer per question, any lost answer meant HOLD,** also when nothing had changed. Now a drop that can be chance goes to a person, and only one that chance hardly explains holds.
- **"Not clearly worse" looked the same as "not worse".** Every result now says between which two numbers the real change is likely to be. With `maxPossibleDrop` you can ask for more: no worse than so many points, or a person looks.
- **Answers that go wrong together.** If you record a `batch` with each answer, it notices when the wrong ones come from the same batch.
- Chances now say what they assume: `p = 0.0009 assuming no change`.

If you relied on the old limits, put them in your policy:

```json
{"maxP95LatencyMs": 250, "maxP99LatencyMs": 1000, "maxCostPer1kUsd": 5, "maxUnitCostUsd": 0.05, "maxRegressions": 0}
```
