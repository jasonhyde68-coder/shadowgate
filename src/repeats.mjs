/**
 * Several answers per case. A model can answer the same case differently each time, so one answer that got worse proves little.
 *
 * The question asked here: if both versions were the same, how often would sharing out the recorded answers between them
 * look at least this bad? Exact, and only within each case, so an easy case never stands in for a hard one.
 */

/** Together the checks below may raise a false alarm in at most 1 of 20 comparisons of a version with itself. */
export const FALSE_ALARMS = 0.05;
/** All cases together, one group, one case, sure but wrong. */
export const CHECKS = 4;
export const LEVEL = FALSE_ALARMS / CHECKS;
const EPS = 1e-9;

const logFact = [0];
function lf(n) {
  for (let i = logFact.length; i <= n; i++) logFact.push(logFact[i - 1] + Math.log(i));
  return logFact[n];
}
const logChoose = (n, k) => lf(n) - lf(k) - lf(n - k);

/** How many of the `hits` land with the new version when n + m answers are shared out: [{ x, p }], lowest first. */
function shares(n, m, hits) {
  const out = [];
  for (let x = Math.max(0, hits - n); x <= Math.min(m, hits); x++) {
    out.push({ x, p: Math.exp(logChoose(m, x) + logChoose(n, hits - x) - logChoose(n + m, hits)) });
  }
  return out;
}

/** cases: [{ n, b, m, c }]: today right b of n times, the new version c of m. The same kind is worked out once. */
function kinds(cases) {
  const map = new Map();
  for (const k of cases) {
    const key = `${k.n}/${k.m}/${k.b + k.c}`;
    if (!map.has(key)) map.set(key, { ...k, hits: k.b + k.c, count: 0, dist: shares(k.n, k.m, k.b + k.c) });
    map.get(key).count++;
  }
  return [...map.values()].filter((k) => k.dist.length > 1); // always right or always wrong: nothing to share out
}

/** Chance that this one case alone comes out this low (or, turned around, this high). */
const oneCase = ({ n, b, m, c }) => shares(n, m, b + c).filter((s) => s.x <= c).reduce((a, s) => a + s.p, 0);

/** Chance that at least one of all the cases comes out as low as p. With many cases, one odd one is normal. */
function anyCase(p, groups, extra = 0) {
  let none = Math.log1p(-Math.min(extra, 1 - 1e-15));
  for (const g of groups) {
    let sum = 0;
    let reach = 0;
    for (const s of g.dist) {
      sum += s.p;
      if (sum > p * (1 + EPS)) break;
      reach = sum;
    }
    none += g.count * Math.log1p(-Math.min(reach, 1 - 1e-15));
  }
  return -Math.expm1(none);
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/** Chance that all these cases together come out at least this low. Exact, or the normal curve when there are very many. */
export function chanceOfDrop(cases) {
  const groups = kinds(cases);
  if (!groups.length) return 1;
  // every case weighs the same, however many answers it has
  let scale = 1;
  for (const g of groups) scale = (scale * g.n * g.m) / gcd(scale, g.n * g.m);
  const whole = Number.isSafeInteger(scale) && scale < 1e9;
  for (const g of groups) g.step = whole ? Math.round((scale * (g.n + g.m)) / (g.n * g.m)) : (g.n + g.m) / (g.n * g.m);
  const unit = whole ? groups.reduce((a, g) => gcd(a, g.step), 0) : 1;
  for (const g of groups) g.step /= unit;

  const stepOf = new Map(groups.map((g) => [`${g.n}/${g.m}`, g.step]));
  let seen = 0;
  for (const k of cases) {
    const lowest = Math.max(0, k.b + k.c - k.n);
    if (Math.min(k.m, k.b + k.c) > lowest) seen += stepOf.get(`${k.n}/${k.m}`) * (k.c - lowest);
  }
  const size = groups.reduce((a, g) => a + g.count * g.step * (g.dist.length - 1), 0);
  const many = groups.reduce((a, g) => a + g.count, 0);

  if (whole && size * many < 2e7) {
    let all = new Float64Array([1]);
    for (const g of groups) {
      for (let i = 0; i < g.count; i++) {
        const next = new Float64Array(all.length + g.step * (g.dist.length - 1));
        g.dist.forEach((s, j) => {
          for (let k = 0; k < all.length; k++) next[k + j * g.step] += all[k] * s.p;
        });
        all = next;
      }
    }
    let p = 0;
    for (let i = 0; i <= Math.round(seen); i++) p += all[i];
    return Math.min(1, p);
  }
  let mean = 0;
  let spread = 0;
  for (const g of groups) {
    const low = g.dist[0].x;
    const avg = g.dist.reduce((a, s) => a + s.p * (s.x - low), 0);
    mean += g.count * g.step * avg;
    spread += g.count * g.step ** 2 * g.dist.reduce((a, s) => a + s.p * (s.x - low - avg) ** 2, 0);
  }
  return normalCdf((seen - mean) / Math.sqrt(spread));
}

function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z < 0 ? tail : 1 - tail;
}

const turned = (cases) => cases.map((k) => ({ ...k, b: k.n - k.b, c: k.m - k.c }));
export const chanceOfGain = (cases) => chanceOfDrop(turned(cases));

/** For each case: is it lower, or higher, than chance explains with this many cases? */
export function clearCases(cases) {
  const side = (list) => {
    const groups = kinds(list);
    return list.map((k) => (k.c / k.m < k.b / k.n ? anyCase(oneCase(k), groups) <= LEVEL + EPS : false));
  };
  const worse = side(cases);
  const better = side(turned(cases));
  return cases.map((_, i) => (worse[i] ? 'worse' : better[i] ? 'better' : null));
}

/**
 * Would it be noticed if one case that is right every time today went wrong every time?
 * Returns how many such cases there are, for how many it would pass unnoticed, and about how many answers would do.
 */
export function blindSpots(cases) {
  const groups = kinds(cases);
  const solid = cases.filter((k) => k.b === k.n);
  const seen = new Map();
  const unnoticed = solid.filter((k) => {
    const key = `${k.n}/${k.m}`;
    if (!seen.has(key)) {
      const p = Math.exp(-logChoose(k.n + k.m, k.n));
      seen.set(key, anyCase(p, groups, p) > LEVEL + EPS);
    }
    return seen.get(key);
  }).length;
  const vary = groups.reduce((a, g) => a + g.count, 0);
  let needed = 2;
  while (needed < 100 && -Math.expm1((vary + 1) * Math.log1p(-Math.exp(-logChoose(2 * needed, needed)))) > LEVEL) needed++;
  return { solid: solid.length, unnoticed, needed };
}
