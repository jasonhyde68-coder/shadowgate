/**
 * Paired statistical & calibration primitives (zero external dependencies).
 * Prevents shipping noise as "lift" (McNemar's test, Wilson CI) and catches
 * overconfident routing collapse (Brier score, overconfident error rate).
 */

/** Standard normal CDF approximation (Abramowitz & Stegun 7.1.26, max err < 1.5e-7) */
function normalCdf(z) {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

/**
 * Paired McNemar's test (with continuity correction) on discordant pairs:
 *   b = baseline right, candidate wrong (regressions)
 *   c = baseline wrong, candidate right (improvements)
 */
export function mcnemarTest(regressions, improvements) {
  const discordant = regressions + improvements;
  if (discordant === 0) {
    return { discordant: 0, chi2: 0, pValue: 1, significantAt05: false };
  }
  // Exact binomial two-sided p-value for small discordant counts (< 25)
  if (discordant < 25) {
    const k = Math.min(regressions, improvements);
    let tail = 0;
    const total = Math.pow(2, discordant);
    let comb = 1;
    for (let i = 0; i <= k; i++) {
      if (i > 0) comb = (comb * (discordant - i + 1)) / i;
      tail += comb / total;
    }
    const pValue = Math.min(1, Number((2 * tail).toFixed(6)));
    return { discordant, chi2: null, pValue, significantAt05: pValue < 0.05 };
  }
  const diff = Math.abs(improvements - regressions) - 1;
  const chi2 = Number(((diff * diff) / discordant).toFixed(4));
  const z = Math.sqrt(chi2);
  const pValue = Number((2 * (1 - normalCdf(z))).toFixed(6));
  return { discordant, chi2, pValue, significantAt05: pValue < 0.05 };
}

/** Wilson 95% confidence interval for a proportion k / n */
export function wilsonInterval(k, n, z = 1.959964) {
  if (!n) return { low: 0, high: 0 };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    low: Number(Math.max(0, center - half).toFixed(4)),
    high: Number(Math.min(1, center + half).toFixed(4)),
  };
}

/**
 * Calibration metrics, over the answers that have both a right answer and a recorded confidence:
 * - brierScore: mean((confidence - outcome)^2), lower is better (0 = perfect)
 * - overconfidentErrorRate: fraction of them that are WRONG with confidence >= threshold
 * A confidence that was not recorded is not taken for certainty.
 */
export function calibrationStats(runs, overconfThreshold = 0.85) {
  const known = runs.filter((r) => typeof r.correct === 'boolean' && Number.isFinite(r.confidence));
  if (!known.length) return { recorded: 0, brierScore: null, overconfidentErrors: 0, overconfidentErrorRate: null };
  let brierSum = 0;
  let overconf = 0;
  for (const r of known) {
    const conf = Math.min(1, Math.max(0, r.confidence));
    brierSum += (conf - (r.correct ? 1 : 0)) ** 2;
    if (!r.correct && conf >= overconfThreshold) overconf++;
  }
  return {
    recorded: known.length,
    brierScore: Number((brierSum / known.length).toFixed(4)),
    overconfidentErrors: overconf,
    overconfidentErrorRate: overconf / known.length,
  };
}
