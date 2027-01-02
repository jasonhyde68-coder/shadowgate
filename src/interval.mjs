/**
 * How far the change could be from the one that was measured: a 95% interval for the average change over the questions.
 *
 * Several answers per case: the score interval of Miettinen and Nurminen (1985), with every case as its own stratum and
 * every case weighing the same. One answer per case: the score interval of Tango (1998) for pairs.
 * Both are about these questions. They say nothing about questions that were not asked.
 */
const Z95 = 1.959964;

/** Share right today and now, when the new version is exactly `delta` better, that fits the recorded answers best. */
export function bestFit(b, n, c, m, delta) {
  const now = c / m;
  const today = b / n;
  const ratio = n / m;
  const k3 = 1 + ratio;
  const k2 = -(1 + ratio + now + ratio * today + delta * (ratio + 2));
  const k1 = delta * delta + delta * (2 * now + ratio + 1) + now + ratio * today;
  const k0 = -now * delta * (1 + delta);
  const v = (k2 / (3 * k3)) ** 3 - (k2 * k1) / (6 * k3 * k3) + k0 / (2 * k3);
  const u = (v < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (k2 / (3 * k3)) ** 2 - k1 / (3 * k3)));
  const w = (Math.PI + Math.acos(u === 0 ? 0 : Math.min(1, Math.max(-1, v / u ** 3)))) / 3;
  const p = Math.min(1, Math.max(0, delta, 2 * u * Math.cos(w) - k2 / (3 * k3)));
  return { now: p, today: Math.min(1, Math.max(0, p - delta)) };
}

/** Where a falling function passes `goal`. */
function crossing(f, from, to, goal) {
  let low = from;
  let high = to;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (f(mid) > goal) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** cases: [{ n, b, m, c }]: today right b of n times, the new version c of m. Null without cases. */
export function changeInterval(cases, z = Z95) {
  if (!cases.length) return null;
  const all = cases.length;
  const change = cases.reduce((a, k) => a + k.c / k.m - k.b / k.n, 0) / all;
  const once = cases.every((k) => k.n === 1 && k.m === 1);

  let spread; // the variance of the average change, if the true change were delta
  if (once) {
    const better = cases.filter((k) => k.c > k.b).length;
    const worse = cases.filter((k) => k.c < k.b).length;
    spread = (delta) => {
      const B = -better - worse + (2 * all - better + worse) * delta;
      const C = -worse * delta * (1 - delta);
      const q = (Math.sqrt(Math.max(0, B * B - 8 * all * C)) - B) / (4 * all);
      return (2 * q + delta * (1 - delta)) / all;
    };
  } else {
    const kinds = new Map();
    for (const k of cases) {
      const key = `${k.b}/${k.n}/${k.c}/${k.m}`;
      if (!kinds.has(key)) kinds.set(key, { ...k, count: 0 });
      kinds.get(key).count++;
    }
    spread = (delta) => {
      let sum = 0;
      for (const k of kinds.values()) {
        const p = bestFit(k.b, k.n, k.c, k.m, delta);
        sum += k.count * ((p.now * (1 - p.now)) / k.m + (p.today * (1 - p.today)) / k.n) * ((k.n + k.m) / (k.n + k.m - 1));
      }
      return sum / (all * all);
    };
  }
  const score = (delta) => {
    const s = Math.sqrt(Math.max(0, spread(delta)));
    return s > 0 ? (change - delta) / s : change > delta ? Infinity : change < delta ? -Infinity : 0;
  };
  return { change, low: crossing(score, -1, change, z), high: crossing(score, change, 1, -z) };
}
