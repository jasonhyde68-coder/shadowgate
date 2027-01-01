import { runInvariants } from './invariants.mjs';

/**
 * Tiered Escalation Router:
 *   heuristic (fast, ~$0) -> fast_model -> frontier_model -> human_review
 *
 * Mirrors real-world routing across DoorDash, LinkedIn, Netflix, Stitch Fix, and Airbnb:
 * handle clear cases cheaply, escalate uncertain/high-stakes/dissonant cases cleanly.
 */
export function runTieredRoute(event, tiers, invariants = []) {
  let totalLatencyMs = 0;
  let totalCostUsd = 0;
  const trail = [];
  let finalDecision = null;
  let finalViolations = [];
  let tierUsed = 'none';

  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i];
    const out = tier.evaluate(event);
    const latencyMs = out.latencyMs ?? tier.defaultLatencyMs ?? 1;
    const costUsd = out.costUsd ?? tier.defaultCostUsd ?? 0;

    totalLatencyMs += latencyMs;
    totalCostUsd += costUsd;

    const violations = runInvariants(event, out, invariants);
    const minConf = tier.minConfidence ?? 0.85;
    const highStakesBlock = Boolean(tier.escalateOnHighStakes && event.stakes === 'high');
    const lowConfidence = (out.confidence ?? 0) < minConf;
    const hasHardViolation = violations.some((v) => v.severity === 'hard');

    const escalated = lowConfidence || highStakesBlock || hasHardViolation;
    const escalationReason = hasHardViolation
      ? `invariant:${violations[0].code}`
      : highStakesBlock
        ? 'high_stakes'
        : lowConfidence
          ? `low_confidence:${(out.confidence ?? 0).toFixed(2)}<${minConf}`
          : null;

    trail.push({
      tier: tier.name,
      label: out.label,
      confidence: out.confidence ?? 0,
      latencyMs,
      costUsd,
      violations,
      escalated,
      escalationReason,
      reason: out.reason || '',
    });

    finalDecision = out;
    finalViolations = violations;
    tierUsed = tier.name;

    if (!escalated) {
      return {
        label: out.label,
        confidence: out.confidence ?? 0,
        reason: out.reason || '',
        tierUsed,
        needsHuman: false,
        escalationReason: null,
        violations: [],
        latencyMs: Number(totalLatencyMs.toFixed(2)),
        costUsd: Number(totalCostUsd.toFixed(6)),
        trail,
      };
    }
  }

  // Exhausted automated tiers without clearing confidence/invariant/stakes gates -> human review
  const lastStep = trail[trail.length - 1];
  return {
    label: finalDecision?.label ?? 'REVIEW',
    confidence: finalDecision?.confidence ?? 0,
    reason: finalDecision?.reason || '',
    tierUsed: 'human_review',
    needsHuman: true,
    escalationReason: lastStep?.escalationReason || 'exhausted_tiers',
    violations: finalViolations,
    latencyMs: Number(totalLatencyMs.toFixed(2)),
    costUsd: Number(totalCostUsd.toFixed(6)),
    trail,
  };
}
