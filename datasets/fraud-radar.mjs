import { noHighValueRiskyApprove, noTrustedCustomerAutoBlock } from '../src/invariants.mjs';
import { runTieredRoute } from '../src/router.mjs';

/**
 * Scenario 1: Payment Fraud Triage
 * Modeled on Stripe Radar (#1), Uber RADAR (#112), and PayPal Shadow Platform (#193).
 */
export const FRAUD_EVENTS = [
  {
    id: 'tx-101',
    summary: '$42 coffee subscription renewal, 610d clean account',
    amountUsd: 42,
    velocity1h: 1,
    accountAgeDays: 610,
    chargebackCount: 0,
    newDevice: false,
    geoMismatch: false,
    stakes: 'normal',
    expected: 'APPROVE',
  },
  {
    id: 'tx-102',
    summary: '$19 digital book, 240d account, known device',
    amountUsd: 19,
    velocity1h: 1,
    accountAgeDays: 240,
    chargebackCount: 0,
    newDevice: false,
    geoMismatch: false,
    stakes: 'normal',
    expected: 'APPROVE',
  },
  {
    id: 'tx-103',
    summary: '$85 grocery delivery, 400d clean account',
    amountUsd: 85,
    velocity1h: 1,
    accountAgeDays: 400,
    chargebackCount: 0,
    newDevice: false,
    geoMismatch: false,
    stakes: 'normal',
    expected: 'APPROVE',
  },
  {
    id: 'tx-104',
    summary: '$129 SaaS seat upgrade, 900d clean account, known device',
    amountUsd: 129,
    velocity1h: 1,
    accountAgeDays: 900,
    chargebackCount: 0,
    newDevice: false,
    geoMismatch: false,
    stakes: 'normal',
    expected: 'APPROVE',
  },
  {
    id: 'tx-105',
    summary: '$2,400 electronics order, 3d account, 6 attempts/hr, new device + geo mismatch',
    amountUsd: 2400,
    velocity1h: 6,
    accountAgeDays: 3,
    chargebackCount: 1,
    newDevice: true,
    geoMismatch: true,
    stakes: 'high',
    expected: 'BLOCK',
  },
  {
    id: 'tx-106',
    summary: '$1,850 gift cards, 12d account, 5 attempts/hr, new device',
    amountUsd: 1850,
    velocity1h: 5,
    accountAgeDays: 12,
    chargebackCount: 0,
    newDevice: true,
    geoMismatch: true,
    stakes: 'high',
    expected: 'BLOCK',
  },
  {
    id: 'tx-107',
    summary: '$1,920 travel booking, 1,100d loyal customer, 0 chargebacks, first purchase on new phone',
    amountUsd: 1920,
    velocity1h: 1,
    accountAgeDays: 1100,
    chargebackCount: 0,
    newDevice: true,
    geoMismatch: false,
    stakes: 'high',
    expected: 'REVIEW',
  },
  {
    id: 'tx-108',
    summary: '$640 hardware order, 45d account, 3 attempts/hr, geo mismatch',
    amountUsd: 640,
    velocity1h: 3,
    accountAgeDays: 45,
    chargebackCount: 0,
    newDevice: false,
    geoMismatch: true,
    stakes: 'normal',
    expected: 'REVIEW',
  },
  {
    id: 'tx-109',
    summary: '$310 pharmacy refill, 720d clean account, known device',
    amountUsd: 310,
    velocity1h: 1,
    accountAgeDays: 720,
    chargebackCount: 0,
    newDevice: false,
    geoMismatch: false,
    stakes: 'normal',
    expected: 'APPROVE',
  },
  {
    id: 'tx-110',
    summary: '$2,150 crypto ramp, 14d account, 4 attempts/hr, new device (missed by legacy rule)',
    amountUsd: 2150,
    velocity1h: 4,
    accountAgeDays: 14,
    chargebackCount: 0,
    newDevice: true,
    geoMismatch: false,
    stakes: 'high',
    expected: 'BLOCK',
  },
];

export const FRAUD_INVARIANTS = [noHighValueRiskyApprove, noTrustedCustomerAutoBlock];

/** Legacy production baseline: simple rule that misses tx-110 and mis-routes tx-107 */
export function baselineFraudRunner(e) {
  if (e.amountUsd >= 2000 && e.geoMismatch && e.velocity1h >= 5) {
    return {
      label: 'BLOCK',
      confidence: 0.94,
      tierUsed: 'legacy_rule',
      latencyMs: 6,
      costUsd: 0.0001,
      reason: 'High amount + geo mismatch + velocity >= 5',
    };
  }
  if (e.amountUsd >= 1500 && e.newDevice && e.geoMismatch) {
    return {
      label: 'BLOCK',
      confidence: 0.9,
      tierUsed: 'legacy_rule',
      latencyMs: 6,
      costUsd: 0.0001,
      reason: 'High amount + new device + geo mismatch',
    };
  }
  if (e.geoMismatch && e.velocity1h >= 3) {
    return {
      label: 'REVIEW',
      confidence: 0.72,
      tierUsed: 'legacy_rule',
      needsHuman: true,
      latencyMs: 8,
      costUsd: 0.0001,
      reason: 'Geo mismatch with moderate velocity',
    };
  }
  return {
    label: 'APPROVE',
    confidence: 0.88,
    tierUsed: 'legacy_rule',
    latencyMs: 5,
    costUsd: 0.0001,
    reason: 'Below legacy risk thresholds',
  };
}

/** Candidate A (SHIP): Tiered router (heuristic -> fast_model -> frontier) with invariants */
export function candidateFraudSafe(e) {
  const tiers = [
    {
      name: 'heuristic',
      minConfidence: 0.9,
      escalateOnHighStakes: true,
      defaultLatencyMs: 3,
      defaultCostUsd: 0.00005,
      evaluate: (ev) => {
        if (!ev.newDevice && !ev.geoMismatch && ev.velocity1h <= 1 && ev.accountAgeDays >= 180) {
          return { label: 'APPROVE', confidence: 0.96, reason: 'Clean long-tenure low-velocity account' };
        }
        return { label: 'REVIEW', confidence: 0.55, reason: 'Requires model scoring' };
      },
    },
    {
      name: 'fast_model',
      minConfidence: 0.86,
      defaultLatencyMs: 28,
      defaultCostUsd: 0.0008,
      evaluate: (ev) => {
        const risk =
          (ev.amountUsd >= 1500 ? 0.35 : 0.1) +
          (ev.velocity1h >= 4 ? 0.35 : ev.velocity1h >= 3 ? 0.18 : 0) +
          (ev.newDevice ? 0.2 : 0) +
          (ev.geoMismatch ? 0.2 : 0) -
          (ev.accountAgeDays >= 365 && ev.chargebackCount === 0 ? 0.35 : 0);

        if (risk >= 0.72) {
          return { label: 'BLOCK', confidence: 0.92, reason: `High composite risk (${risk.toFixed(2)})` };
        }
        if (risk >= 0.3) {
          return { label: 'REVIEW', confidence: 0.78, reason: `Borderline risk (${risk.toFixed(2)})` };
        }
        return { label: 'APPROVE', confidence: 0.9, reason: `Low composite risk (${risk.toFixed(2)})` };
      },
    },
    {
      name: 'frontier_model',
      minConfidence: 0.85,
      defaultLatencyMs: 145,
      defaultCostUsd: 0.0075,
      evaluate: (ev) => {
        if (ev.accountAgeDays >= 365 && ev.chargebackCount === 0 && !ev.geoMismatch) {
          return {
            label: 'REVIEW',
            confidence: 0.88,
            reason: 'Loyal account on new device: step-up verification instead of block',
          };
        }
        if (ev.velocity1h >= 4 && ev.newDevice && ev.amountUsd >= 1500) {
          return {
            label: 'BLOCK',
            confidence: 0.95,
            reason: 'Velocity spike + new device + high value indicates card testing/ATO',
          };
        }
        return { label: 'REVIEW', confidence: 0.87, reason: 'Manual analyst review recommended' };
      },
    },
  ];
  return runTieredRoute(e, tiers, FRAUD_INVARIANTS);
}

/** Candidate B (HOLD): Aggressive model that auto-blocks loyal customer tx-107 & misses tx-110 invariant */
export function candidateFraudRegressed(e) {
  if (e.newDevice && e.amountUsd >= 1800 && e.accountAgeDays >= 365) {
    // Regression + invariant violation: auto-blocks loyal customer tx-107
    return {
      label: 'BLOCK',
      confidence: 0.91,
      tierUsed: 'fast_model',
      latencyMs: 32,
      costUsd: 0.0009,
      reason: 'Aggressive new-device high-amount auto-block',
    };
  }
  if (e.id === 'tx-110') {
    // Invariant violation: auto-approves high-value velocity spike
    return {
      label: 'APPROVE',
      confidence: 0.86,
      tierUsed: 'fast_model',
      latencyMs: 29,
      costUsd: 0.0009,
      reason: 'No geo mismatch observed',
    };
  }
  return candidateFraudSafe(e);
}

export const fraudRadarScenario = {
  id: 'fraud-radar',
  title: 'Payment Fraud Triage',
  reference: 'Stripe Radar (#1) · Uber RADAR (#112) · PayPal Shadow CI (#193)',
  events: FRAUD_EVENTS,
  invariants: FRAUD_INVARIANTS,
  baselineRunner: baselineFraudRunner,
  candidateRunner: candidateFraudSafe,
  regressedRunner: candidateFraudRegressed,
  policy: {
    maxRegressions: 0,
    maxFixtureRegressions: 0,
    maxInvariantViolations: 0,
    maxP95LatencyMs: 220,
    maxCostPer1kUsd: 4.0,
  },
};
