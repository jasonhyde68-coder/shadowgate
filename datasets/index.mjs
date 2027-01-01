import { fraudRadarScenario } from './fraud-radar.mjs';
import { storeDissonanceScenario } from './store-dissonance.mjs';
import { incidentTriageScenario } from './incident-triage.mjs';

export const SCENARIOS = {
  'fraud-radar': fraudRadarScenario,
  'store-dissonance': storeDissonanceScenario,
  'incident-triage': incidentTriageScenario,
};

export function getScenario(id) {
  const s = SCENARIOS[id];
  if (!s) {
    throw new Error(`Unknown scenario "${id}". Available: ${Object.keys(SCENARIOS).join(', ')}`);
  }
  return s;
}
