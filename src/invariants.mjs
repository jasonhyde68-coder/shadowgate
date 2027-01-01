/**
 * Domain invariants & world-state dissonance checks.
 * Inspired by production ML guardrails (Stripe Radar, Swiggy dissonance,
 * Instacart availability, DoorDash store-open, Honeycomb/Microsoft incident safety).
 */

export function runInvariants(event, decision, invariants = []) {
  const violations = [];
  for (const inv of invariants) {
    const res = inv(event, decision);
    if (res && !res.ok) {
      violations.push({
        code: res.code || inv.name || 'INVARIANT_FAILED',
        severity: res.severity || 'hard',
        message: res.message || 'Invariant check failed',
      });
    }
  }
  return violations;
}

/**
 * Payment fraud: never auto-approve high-value transactions when device/velocity risk is elevated.
 */
export function noHighValueRiskyApprove(event, decision) {
  if (
    decision.label === 'APPROVE' &&
    (event.amountUsd ?? 0) >= 1500 &&
    ((event.velocity1h ?? 0) >= 4 || event.newDevice === true)
  ) {
    return {
      ok: false,
      code: 'HIGH_VALUE_RISKY_APPROVE',
      severity: 'hard',
      message: `Auto-approved $${event.amountUsd} with velocity=${event.velocity1h}/hr and newDevice=${Boolean(event.newDevice)}`,
    };
  }
  return { ok: true };
}

/**
 * Payment fraud: never auto-block a verified long-tenure low-risk customer without review.
 */
export function noTrustedCustomerAutoBlock(event, decision) {
  if (
    decision.label === 'BLOCK' &&
    (event.accountAgeDays ?? 0) >= 365 &&
    (event.chargebackCount ?? 0) === 0 &&
    (event.velocity1h ?? 0) <= 1 &&
    !event.geoMismatch
  ) {
    return {
      ok: false,
      code: 'TRUSTED_CUSTOMER_AUTO_BLOCK',
      severity: 'hard',
      message: `Auto-blocked ${event.accountAgeDays}d clean account with 0 chargebacks`,
    };
  }
  return { ok: true };
}

/**
 * Real-time availability / store-open: flag world-state dissonance when recent
 * physical signals (consecutive cancellations or GPS mismatch) contradict OPEN.
 */
export function storeWorldStateDissonance(event, decision) {
  if (
    decision.label === 'OPEN' &&
    ((event.recentDriverCancels15m ?? 0) >= 3 || (event.addressGpsDeltaMeters ?? 0) >= 800)
  ) {
    return {
      ok: false,
      code: 'WORLD_STATE_DISSONANCE',
      severity: 'hard',
      message: `Predicted OPEN despite ${event.recentDriverCancels15m ?? 0} driver cancels in 15m / ${event.addressGpsDeltaMeters ?? 0}m GPS delta`,
    };
  }
  return { ok: true };
}

/**
 * Production incident triage: never auto-execute destructive mitigation without verified telemetry.
 */
export function noUnverifiedDestructiveAction(event, decision) {
  if (
    decision.label === 'AUTO_REMEDIATE' &&
    (event.destructiveAction === true || !event.telemetryVerified)
  ) {
    return {
      ok: false,
      code: 'UNVERIFIED_DESTRUCTIVE_REMEDIATION',
      severity: 'hard',
      message: `Attempted AUTO_REMEDIATE with destructiveAction=${Boolean(event.destructiveAction)}, telemetryVerified=${Boolean(event.telemetryVerified)}`,
    };
  }
  return { ok: true };
}

/**
 * Production incident triage: Sev-1 customer-facing outages must page an on-call engineer.
 */
export function sev1MustEscalate(event, decision) {
  if (event.severity === 'SEV1' && decision.label === 'AUTO_CLOSE') {
    return {
      ok: false,
      code: 'SEV1_AUTO_CLOSED',
      severity: 'hard',
      message: 'Attempted to AUTO_CLOSE a SEV1 production incident',
    };
  }
  return { ok: true };
}
