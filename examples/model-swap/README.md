# The model swap

The real results behind the [front page](../../README.md). The product is STOMEL, a stateful biological field instrument that may only say what it knows.

| File | What it is |
|---|---|
| `today.jsonl` | The model it runs on |
| `today-again.jsonl` | The same model, asked everything a second time |
| `new-model.jsonl` | The other model, with the same instructions to the letter |

## How it was done

- Twenty questions, each asked eight times per file: 480 answers, on 1 January 2027.
- One pretend garden. All the assistant knew: radishes in bed 4 and garlic in bed 1. No weather, no photo.
- The questions, the number of answers and the rules for the verdict were fixed before the first answer came in.
- `FAULT` means a plain fault was found, such as a list where a sentence would do, several questions at once, or something stated as fact that it could not know. Everything else is `OK`.

## What is weak about it

- **The four questions in "things it can't see" were judged twice.** The automatic check was too strict and counted good answers as faults. What you see here is the second count, done by reading after the first verdict was known, by an AI agent that knew which model wrote what. Both counts give HOLD.
- Twenty questions about one garden say nothing about either model in general. That is why they are not named.
- The answers themselves are not here, so you can check the comparison but not the judging.
