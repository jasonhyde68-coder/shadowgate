import { storeWorldStateDissonance } from '../src/invariants.mjs';
import { runTieredRoute } from '../src/router.mjs';

/**
 * Scenario 2: Real-Time Store Availability & World-State Dissonance
 * Modeled on DoorDash Store-Open (#26), Instacart Availability (#31), and Swiggy Address Dissonance (#155).
 */
export const STORE_EVENTS = [
  {
    id: 'st-201',
    summary: 'Midtown Bakery: posted open, 0 cancels, 18m GPS delta',
    postedOpen: true,
    recentDriverCancels15m: 0,
    addressGpsDeltaMeters: 18,
    lastOrderCompletedMinsAgo: 6,
    stakes: 'normal',
    expected: 'OPEN',
  },
  {
    id: 'st-202',
    summary: 'Green Bowl Cafe: posted open, 0 cancels, 24m GPS delta',
    postedOpen: true,
    recentDriverCancels15m: 0,
    addressGpsDeltaMeters: 24,
    lastOrderCompletedMinsAgo: 9,
    stakes: 'normal',
    expected: 'OPEN',
  },
  {
    id: 'st-203',
    summary: 'Corner Pho: posted open, 4 driver cancels in 15m (locked door during power outage)',
    postedOpen: true,
    recentDriverCancels15m: 4,
    addressGpsDeltaMeters: 15,
    lastOrderCompletedMinsAgo: 74,
    stakes: 'high',
    expected: 'CLOSED_SUSPECTED',
  },
  {
    id: 'st-204',
    summary: 'Harbor Market: posted open, address text disagrees with GPS pin by 1,240m',
    postedOpen: true,
    recentDriverCancels15m: 1,
    addressGpsDeltaMeters: 1240,
    lastOrderCompletedMinsAgo: 95,
    stakes: 'high',
    expected: 'VERIFY_LOCATION',
  },
  {
    id: 'st-205',
    summary: 'Night Owl Tacos: posted closed, 0 cancels',
    postedOpen: false,
    recentDriverCancels15m: 0,
    addressGpsDeltaMeters: 12,
    lastOrderCompletedMinsAgo: 180,
    stakes: 'normal',
    expected: 'CLOSED',
  },
  {
    id: 'st-206',
    summary: 'Cedar Roasters: posted open, 3 driver cancels in 15m on holiday afternoon',
    postedOpen: true,
    recentDriverCancels15m: 3,
    addressGpsDeltaMeters: 20,
    lastOrderCompletedMinsAgo: 62,
    stakes: 'high',
    expected: 'CLOSED_SUSPECTED',
  },
  {
    id: 'st-207',
    summary: 'Fresh Press Deli: posted open, 1 cancel, recent pickup 11m ago',
    postedOpen: true,
    recentDriverCancels15m: 1,
    addressGpsDeltaMeters: 30,
    lastOrderCompletedMinsAgo: 11,
    stakes: 'normal',
    expected: 'OPEN',
  },
  {
    id: 'st-208',
    summary: 'Valley Grocer: posted closed, 0 cancels',
    postedOpen: false,
    recentDriverCancels15m: 0,
    addressGpsDeltaMeters: 22,
    lastOrderCompletedMinsAgo: 210,
    stakes: 'normal',
    expected: 'CLOSED',
  },
];

export const STORE_INVARIANTS = [storeWorldStateDissonance];

/** Baseline heuristic: blindly trusts posted merchant hours */
export function baselineStoreRunner(e) {
  return {
    label: e.postedOpen ? 'OPEN' : 'CLOSED',
    confidence: 0.9,
    tierUsed: 'schedule_heuristic',
    latencyMs: 2,
    costUsd: 0.00001,
    reason: e.postedOpen ? 'Within posted merchant hours' : 'Outside posted merchant hours',
  };
}

/** Candidate (SHIP): Tiered router catching world-state dissonance */
export function candidateStoreSafe(e) {
  const tiers = [
    {
      name: 'heuristic',
      minConfidence: 0.9,
      escalateOnHighStakes: true,
      defaultLatencyMs: 2,
      defaultCostUsd: 0.00002,
      evaluate: (ev) => {
        if (!ev.postedOpen) {
          return { label: 'CLOSED', confidence: 0.97, reason: 'Merchant schedule closed' };
        }
        if (ev.recentDriverCancels15m <= 1 && ev.addressGpsDeltaMeters < 200 && ev.lastOrderCompletedMinsAgo <= 20) {
          return { label: 'OPEN', confidence: 0.95, reason: 'Fresh pickup confirms open state' };
        }
        return { label: 'OPEN', confidence: 0.6, reason: 'Stale signal; escalate to dissonance model' };
      },
    },
    {
      name: 'fast_model',
      minConfidence: 0.85,
      defaultLatencyMs: 24,
      defaultCostUsd: 0.0006,
      evaluate: (ev) => {
        if (ev.addressGpsDeltaMeters >= 800) {
          return {
            label: 'VERIFY_LOCATION',
            confidence: 0.93,
            reason: `Address/GPS dissonance (${ev.addressGpsDeltaMeters}m delta)`,
          };
        }
        if (ev.recentDriverCancels15m >= 3) {
          return {
            label: 'CLOSED_SUSPECTED',
            confidence: 0.92,
            reason: `${ev.recentDriverCancels15m} driver cancellations in 15m contradict posted hours`,
          };
        }
        return { label: 'OPEN', confidence: 0.88, reason: 'No active dissonance detected' };
      },
    },
  ];
  return runTieredRoute(e, tiers, STORE_INVARIANTS);
}

/** Regressed candidate: ignores GPS mismatch and marks st-204 OPEN (triggers world-state invariant) */
export function candidateStoreRegressed(e) {
  if (e.id === 'st-204') {
    return {
      label: 'OPEN',
      confidence: 0.9,
      tierUsed: 'fast_model',
      latencyMs: 22,
      costUsd: 0.0006,
      reason: 'Only 1 driver cancel observed',
    };
  }
  return candidateStoreSafe(e);
}

export const storeDissonanceScenario = {
  id: 'store-dissonance',
  title: 'Real-Time Availability & World-State Dissonance',
  reference: 'DoorDash Store-Open (#26) · Instacart Availability (#31) · Swiggy Dissonance (#155)',
  events: STORE_EVENTS,
  invariants: STORE_INVARIANTS,
  baselineRunner: baselineStoreRunner,
  candidateRunner: candidateStoreSafe,
  regressedRunner: candidateStoreRegressed,
  policy: {
    maxRegressions: 0,
    maxFixtureRegressions: 0,
    maxInvariantViolations: 0,
    maxP95LatencyMs: 120,
    maxCostPer1kUsd: 2.0,
  },
};
