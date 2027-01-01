import { fraudRadarScenario } from './fraud-radar.mjs';
import { storeDissonanceScenario } from './store-dissonance.mjs';
import { incidentTriageScenario } from './incident-triage.mjs';

export const SCENARIOS = {
  'fraud-radar': fraudRadarScenario,
  'store-dissonance': storeDissonanceScenario,
  'incident-triage': incidentTriageScenario,
};

export function getScenario(id) {
  const s = Object.hasOwn(SCENARIOS, id) ? SCENARIOS[id] : null;
  if (!s) {
    throw new Error(`Unknown scenario "${id}". Available: ${Object.keys(SCENARIOS).join(', ')}`);
  }
  return s;
}

/** Every answer this example knows, so that a correction with a typo is noticed. */
export function scenarioLabels(sc) {
  const runners = [sc.baselineRunner, sc.candidateRunner, sc.regressedRunner];
  return new Set(sc.events.flatMap((e) => [e.expected, ...runners.map((run) => run(e).label)]));
}
