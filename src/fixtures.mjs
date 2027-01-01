import fs from 'node:fs';
import path from 'node:path';

/**
 * Expert-in-the-Loop Override -> Permanent CI Regression Fixture store (JSONL).
 * Every human correction becomes a deterministic regression test that blocks future deploys.
 */
export function loadFixtures(filePath, scenario = null) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const item = JSON.parse(trimmed);
    if (!scenario || item.scenario === scenario) {
      out.push(item);
    }
  }
  return out;
}

export function createFixtureFromOverride({
  id,
  scenario,
  event,
  expectedDecision,
  rationale,
  author = 'expert',
}) {
  if (!id || !scenario || !expectedDecision) {
    throw new Error('Fixture requires id, scenario, and expectedDecision');
  }
  return {
    id,
    scenario,
    expectedDecision,
    rationale: rationale || 'Expert override locked as permanent CI regression fixture',
    author,
    createdAt: new Date().toISOString(),
    event,
  };
}

export function saveFixture(filePath, fixture) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const existing = loadFixtures(filePath);
  const filtered = existing.filter((f) => !(f.id === fixture.id && f.scenario === fixture.scenario));
  filtered.push(fixture);
  const body = filtered.map((f) => JSON.stringify(f)).join('\n') + '\n';
  fs.writeFileSync(filePath, body, 'utf8');
  return fixture;
}
