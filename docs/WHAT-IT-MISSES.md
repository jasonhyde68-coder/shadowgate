# What it catches, and what it misses

Measured with answers made up by chance, so we could set the true error rates. Every line below is a situation, played 1,000 times with fresh answers. The settings are the usual ones.

**In short, with eight answers to each question:**

- It leaves a version alone when nothing changed: held in about 1 of 100 comparisons. Looking only at the average holds about half of them.
- It catches a question that breaks completely, and a group of questions that gets clearly worse, also when the average goes up.
- **It mostly misses one question that goes from always right to right half the time.** Ask twenty times if one question matters that much.

## Three ways to decide, on the same answers

Held in how many of 1,000 comparisons. Of every 20 questions, 14 are always right today and 6 vary.

**20 questions, 8 answers each**

| What really happened | Only the average | Any question lower | ShadowGate |
|---|---|---|---|
| Nothing changed | 46% | 95% | **1%** |
| One question, always right, is now always wrong | 97% | 100% | **100%** |
| One question, always right, is now right half the time | 79% | 100% | **16%** |
| A group of 4, always right, is now right half the time | 99.8% | 100% | **100%** |
| The same, while the questions that vary got better | 77% | 100% | **99.8%** |
| Every question 10 points lower | 100% | 100% | **73%** |

**100 questions, 8 answers each**

| What really happened | Only the average | Any question lower | ShadowGate |
|---|---|---|---|
| Nothing changed | 50% | 100% | **1%** |
| One question, always right, is now always wrong | 76% | 100% | **100%** |
| One question, always right, is now right half the time | 65% | 100% | **7%** |
| A group of 4, always right, is now right half the time | 93% | 100% | **99%** |
| The same, while the questions that vary got better | 0% | 100% | **98%** |
| Every question 10 points lower | 100% | 100% | **100%** |

Holding a version as soon as any question scores lower catches everything, but it also holds nearly every version where nothing changed. Then nothing ever ships, or people stop listening.

## How many answers it takes

Held by ShadowGate, by the number of answers to each question.

**20 questions**

| What really happened | 5 | 8 | 12 | 20 |
|---|---|---|---|---|
| Nothing changed | 0.7% | 1% | 1% | 2% |
| One question, always right, is now always wrong | 99.3% | 100% | 100% | 100% |
| One question, always right, is now right half the time | 5% | 16% | 43% | 94% |
| A group of 4, always right, is now right half the time | 89% | 100% | 100% | 100% |
| The same, while the questions that vary got better | 88% | 99.8% | 100% | 100% |
| Every question 10 points lower | 44% | 73% | 94% | 99.7% |

**100 questions**

| What really happened | 5 | 8 | 12 | 20 |
|---|---|---|---|---|
| Nothing changed | 2% | 1% | 1% | 2% |
| One question, always right, is now always wrong | 41% | 100% | 100% | 100% |
| One question, always right, is now right half the time | 4% | 7% | 23% | 76% |
| A group of 4, always right, is now right half the time | 66% | 99% | 100% | 100% |
| The same, while the questions that vary got better | 63% | 98% | 100% | 100% |
| Every question 10 points lower | 99.9% | 100% | 100% | 100% |

More questions make it harder to be sure about a single one. With 5 answers to 100 questions, a question that breaks completely is held in only 41%. In the other 59% the verdict is `ESCALATE`: too few answers, a person has to look. It never said `SHIP`.

## Asking for more certainty

SHIP means that nothing clearly got worse. With `maxPossibleDrop` it has to mean more: the whole range of the likely change has to stay above the drop you allow. Otherwise a person looks.

Shipped in how many of 1,000 comparisons, with 20 questions and 8 answers each:

| What really happened | No limit | At most 10 points | At most 5 points |
|---|---|---|---|
| Nothing changed | 99% | 91% | 35% |
| One question, always right, is now right half the time | 84% | 56% | 9% |

It catches more, and it also sends more good versions to a person. If 5 points matter to you, ask more questions, or ask them more often.

## One answer to each question

Then nobody knows how much the answers vary by themselves, and most comparisons go to a person:

| What really happened | Questions | SHIP | ESCALATE | HOLD |
|---|---|---|---|---|
| Nothing changed | 20 | 29% | 71% | 0% |
| Nothing changed | 100 | 0.3% | 99.4% | 0.3% |
| One question, always right, is now always wrong | 20 | 0% | 99.9% | 0.1% |
| One question, always right, is now always wrong | 100 | 0% | 99.1% | 0.9% |
| Every question 10 points lower | 20 | 4% | 95% | 0.9% |
| Every question 10 points lower | 100 | 0% | 55% | 45% |

## What this does not show

- Real models don't roll dice. Their answers can depend on each other, for example when a service has a bad hour. These results may not carry over to dependent answers. If you record a `batch` with each answer, ShadowGate asks for a person when wrong answers come together in one.
- The situations were chosen by hand. Other damage gives other numbers.
- The simulation assumes perfectly accurate grading. With real answers, judging is where most mistakes get in.

`node benchmarks/measure-misses.mjs` makes the tables again, in about a minute. The same starting number gives the same table, and `npm test` plays part of it again.
