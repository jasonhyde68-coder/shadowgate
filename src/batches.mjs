/**
 * Do wrong answers come together? If everything asked in one batch (one run, one hour, one session) tends to go wrong at
 * the same time, the answers depend on each other. Then there is less evidence than the number of answers suggests, and
 * the chances worked out elsewhere are too small. Only answers with a recorded `batch` can show this.
 */
const ROUNDS = 2000;

function numbers(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * cases: one list per case, [{ batch, right }]. Shuffles right and wrong within each case and counts how often the
 * batches then differ at least this much. Null when the batches cannot show it: fewer than two, or none with two cases.
 * The same answers always give the same result.
 */
export function chanceOfClumping(cases) {
  const index = new Map();
  const shared = new Map();
  const lists = [];
  cases.forEach((answers, k) => {
    const known = answers.filter((a) => a.batch !== undefined);
    for (const a of known) {
      if (!index.has(a.batch)) index.set(a.batch, index.size);
      shared.set(a.batch, (shared.get(a.batch) || new Set()).add(k));
    }
    if (known.length > 1) lists.push({ at: known.map((a) => index.get(a.batch)), wrong: known.map((a) => (a.right ? 0 : 1)) });
  });
  if (index.size < 2 || ![...shared.values()].some((s) => s.size > 1)) return null;
  const varied = lists.filter((l) => l.wrong.includes(0) && l.wrong.includes(1) && new Set(l.at).size > 1);
  if (!varied.length) return 1;
  const expected = new Float64Array(index.size);
  for (const l of varied) {
    const rate = l.wrong.reduce((a, b) => a + b, 0) / l.wrong.length;
    for (const b of l.at) expected[b] += rate;
  }
  const uneven = () => {
    const found = new Float64Array(index.size);
    for (const l of varied) l.at.forEach((b, i) => (found[b] += l.wrong[i]));
    return found.reduce((a, x, i) => a + (x - expected[i]) ** 2, 0);
  };
  const seen = uneven();
  const random = numbers(20270101);
  let asMuch = 0;
  for (let r = 0; r < ROUNDS; r++) {
    for (const l of varied) {
      for (let i = l.wrong.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [l.wrong[i], l.wrong[j]] = [l.wrong[j], l.wrong[i]];
      }
    }
    if (uneven() >= seen - 1e-9) asMuch++;
  }
  return (asMuch + 1) / (ROUNDS + 1);
}
