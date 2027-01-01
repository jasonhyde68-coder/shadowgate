/**
 * Independent blind check of chanceOfDrop (src/repeats.mjs was NOT read).
 *
 * Implements the literal specification from docs/REFERENCE.md:
 * "If both versions were the same, how often would sharing out the recorded
 * answers between them, within each case, look at least this bad?"
 * Every case weighs the same, however many answers it has.
 *
 * Runs 100,000 random shuffles per comparison across 200 made-up comparisons
 * (5 to 30 cases, 3 to 10 answers per version per case).
 *
 * To do less, or other ones at the same time: node benchmarks/check-the-math.mjs 50 7
 * makes 50 comparisons from starting number 7. A third number is the most answers to one case, 10 if left out.
 */
import { chanceOfDrop } from '../src/repeats.mjs';

const NUM_COMPARISONS = Number(process.argv[2] || 200);
const NUM_SHUFFLES = 100_000;
const MOST_ANSWERS = Number(process.argv[4] || 10);
const EPS = 1e-12;

// Deterministic PRNG (xoshiro128** seeded via splitmix32) for reproducibility
function makeRng(seed) {
  let s = seed >>> 0;
  function splitmix() {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  }
  let a = splitmix(), b = splitmix(), c = splitmix(), d = splitmix();
  return function nextUint32() {
    const result = Math.imul(rotl(Math.imul(b, 5), 7), 9) >>> 0;
    const t = b << 9;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= t;
    d = rotl(d, 11);
    return result;
  };
}
function rotl(x, k) {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}
function randInt(rng, lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

/**
 * Draw hypergeometric(N = n + m, K = b + c, draws = n) by literally sharing out
 * the N recorded answers (R ones, N-R zeros) at random into n for today and m for new.
 */
function sampleTodayRights(rng, n, m, totalRight) {
  const N = n + m;
  let remRight = totalRight;
  let remTotal = N;
  let bStar = 0;
  for (let draw = 0; draw < n; draw++) {
    if (remRight === 0) break;
    if (remRight === remTotal) {
      bStar += n - draw;
      break;
    }
    if ((rng() % remTotal) < remRight) {
      bStar++;
      remRight--;
    }
    remTotal--;
  }
  return bStar;
}

/**
 * Equal-weight average drop statistic:
 *   obs = sum_i (b_i / n_i - c_i / m_i)
 * Dividing by K does not change >= comparisons.
 */
function monteCarloChanceOfDrop(cases, shuffles, rng) {
  const K = cases.length;
  const ns = new Int32Array(K);
  const ms = new Int32Array(K);
  const totals = new Int32Array(K);
  const invN = new Float64Array(K);
  const invM = new Float64Array(K);

  let obs = 0;
  for (let i = 0; i < K; i++) {
    const { n, b, m, c } = cases[i];
    ns[i] = n;
    ms[i] = m;
    totals[i] = b + c;
    invN[i] = 1 / n;
    invM[i] = 1 / m;
    obs += b * invN[i] - c * invM[i];
  }

  let asBad = 0;
  for (let s = 0; s < shuffles; s++) {
    let sim = 0;
    for (let i = 0; i < K; i++) {
      const r = totals[i];
      if (r === 0 || r === ns[i] + ms[i]) continue; // constant 0 contribution to diff
      const bStar = sampleTodayRights(rng, ns[i], ms[i], r);
      const cStar = r - bStar;
      sim += bStar * invN[i] - cStar * invM[i];
    }
    if (sim >= obs - EPS) asBad++;
  }
  return { pMc: asBad / shuffles, obsDrop: obs / K };
}

function generateComparisons(rng) {
  const comparisons = [];
  for (let idx = 0; idx < NUM_COMPARISONS; idx++) {
    const K = randInt(rng, 5, 30);
    // Mix of regimes: equal n=m, uneven n!=m, mostly drops, some flat/improvements
    const regime = idx % 4;
    const cases = [];
    for (let i = 0; i < K; i++) {
      const n = randInt(rng, 3, MOST_ANSWERS);
      const m = regime === 0 ? n : randInt(rng, 3, MOST_ANSWERS);
      // Pick underlying pass rates to span small, medium, large, and zero/negative drops
      let pToday = 0.2 + (rng() % 75) / 100; // 0.20..0.94
      let delta = 0;
      if (regime === 0 || regime === 1) delta = -((rng() % 35) / 100); // mild to strong drop
      else if (regime === 2) delta = -((rng() % 12) / 100); // borderline drop
      else delta = ((rng() % 25) - 10) / 100; // mixed drop / flat / improvement
      const pNew = Math.min(1, Math.max(0, pToday + delta));

      let b = 0;
      for (let j = 0; j < n; j++) if ((rng() % 10000) / 10000 < pToday) b++;
      let c = 0;
      for (let j = 0; j < m; j++) if ((rng() % 10000) / 10000 < pNew) c++;
      cases.push({ n, b, m, c });
    }
    comparisons.push({ idx, K, regime, cases });
  }
  return comparisons;
}

const t0 = Date.now();
const rng = makeRng(Number(process.argv[3] || 20270101));
const comparisons = generateComparisons(rng);

const rows = [];
let maxAbsDiff = 0;
let worstRow = null;
let maxAbsDiffDropOnly = 0;
let worstDropRow = null;
let maxZ = 0;
let worstZRow = null;

for (const comp of comparisons) {
  const pCode = chanceOfDrop(comp.cases);
  const { pMc, obsDrop } = monteCarloChanceOfDrop(comp.cases, NUM_SHUFFLES, rng);
  const diff = pMc - pCode;
  const absDiff = Math.abs(diff);
  const se = Math.sqrt((pCode * (1 - pCode)) / NUM_SHUFFLES);
  const z = se > 0 ? absDiff / se : absDiff > 0 ? Infinity : 0;

  const row = {
    idx: comp.idx,
    K: comp.K,
    regime: comp.regime,
    obsDrop: Number(obsDrop.toFixed(4)),
    pCode,
    pMc,
    diff: Number(diff.toFixed(6)),
    absDiff: Number(absDiff.toFixed(6)),
    se: Number(se.toFixed(6)),
    z: Number.isFinite(z) ? Number(z.toFixed(2)) : z,
    cases: comp.cases,
  };
  rows.push(row);

  if (absDiff > maxAbsDiff) {
    maxAbsDiff = absDiff;
    worstRow = row;
  }
  if (obsDrop > EPS && absDiff > maxAbsDiffDropOnly) {
    maxAbsDiffDropOnly = absDiff;
    worstDropRow = row;
  }
  if (z > maxZ) {
    maxZ = z;
    worstZRow = row;
  }
}

const elapsedSec = ((Date.now() - t0) / 1000).toFixed(2);
const dropRows = rows.filter((r) => r.obsDrop > EPS);
const nonDropRows = rows.filter((r) => r.obsDrop <= EPS);
const over3Se = rows.filter((r) => r.z > 3.0);
const over4Se = rows.filter((r) => r.z > 4.0);

console.log(`Completed ${NUM_COMPARISONS} comparisons x ${NUM_SHUFFLES.toLocaleString()} shuffles in ${elapsedSec}s`);
console.log(`Drops (obsDrop > 0): ${dropRows.length} | Flat/Improvements (obsDrop <= 0): ${nonDropRows.length}`);
console.log(`Max |pMc - pCode| overall:     ${maxAbsDiff.toFixed(6)} (idx=${worstRow.idx}, K=${worstRow.K}, obsDrop=${worstRow.obsDrop}, pCode=${worstRow.pCode}, pMc=${worstRow.pMc}, z=${worstRow.z})`);
if (worstDropRow) {
  console.log(`Max |pMc - pCode| drops only:  ${maxAbsDiffDropOnly.toFixed(6)} (idx=${worstDropRow.idx}, K=${worstDropRow.K}, obsDrop=${worstDropRow.obsDrop}, pCode=${worstDropRow.pCode}, pMc=${worstDropRow.pMc}, z=${worstDropRow.z})`);
}
console.log(`Max z-score overall:           ${maxZ} (idx=${worstZRow.idx}, obsDrop=${worstZRow.obsDrop}, pCode=${worstZRow.pCode}, pMc=${worstZRow.pMc}, se=${worstZRow.se})`);
console.log(`Count with |z| > 3.0: ${over3Se.length} | Count with |z| > 4.0: ${over4Se.length}`);
console.log('\nTop 10 largest |pMc - pCode|:');
const top10 = [...rows].sort((a, b) => b.absDiff - a.absDiff).slice(0, 10);
for (const r of top10) {
  console.log(
    `  idx=${String(r.idx).padStart(3)} K=${String(r.K).padStart(2)} obsDrop=${String(r.obsDrop).padStart(7)} pCode=${r.pCode.toFixed(6)} pMc=${r.pMc.toFixed(6)} diff=${(r.diff >= 0 ? '+' : '') + r.diff.toFixed(6)} z=${r.z}`
  );
}
