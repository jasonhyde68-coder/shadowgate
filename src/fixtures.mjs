import fs from 'node:fs';
import path from 'node:path';

/**
 * Human corrections, kept as JSONL. Each one is a case with its right answer that every later version has to get right.
 * Keep the file in Git: a check that cannot find it cannot hold anybody to it.
 */
function readAll(filePath) {
  const out = [];
  const seen = new Set();
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let item;
    try {
      item = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid JSON in ${filePath} at line ${i + 1}: ${err.message}`);
    }
    const blank = (v) => v === undefined || v === null || v === '';
    if (!item || blank(item.id) || blank(item.scenario) || blank(item.expectedDecision)) {
      throw new Error(`Correction in ${filePath} at line ${i + 1} must include "id", "scenario" and "expectedDecision"`);
    }
    item.id = String(item.id);
    const key = JSON.stringify([item.scenario, item.id]);
    if (seen.has(key)) throw new Error(`Correction ${item.scenario}/${item.id} is twice in ${filePath}`);
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Load the corrections for one scenario (or all of them without one).
 * required: the person named this file, so a wrong path, or a file with corrections for other scenarios only, stops the run.
 */
export function loadFixtures(filePath, scenario = null, { required = false } = {}) {
  if (!filePath) return [];
  if (!fs.existsSync(filePath)) {
    if (required) throw new Error(`Corrections file not found: ${filePath}`);
    return [];
  }
  const all = readAll(filePath);
  if (!scenario) return all;
  const mine = all.filter((f) => f.scenario === scenario);
  if (required && all.length && !mine.length) {
    const names = [...new Set(all.map((f) => f.scenario))].join(', ');
    throw new Error(`${filePath} has no corrections for "${scenario}", only for: ${names}. Name the right one with --scenario`);
  }
  return mine;
}

export function createFixtureFromOverride({ id, scenario, event, expectedDecision, rationale, author = 'expert' }) {
  if (!id || !scenario || expectedDecision === undefined || expectedDecision === null || expectedDecision === '') {
    throw new Error('Fixture requires id, scenario, and expectedDecision');
  }
  return {
    id: String(id),
    scenario,
    expectedDecision,
    rationale: rationale || 'Expert override locked as permanent CI regression fixture',
    author,
    createdAt: new Date().toISOString(),
    event,
  };
}

function writeAll(filePath, fixtures) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const next = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(next, fixtures.map((f) => `${JSON.stringify(f)}\n`).join(''), 'utf8');
  fs.renameSync(next, filePath); // all or nothing: a stop halfway never leaves half a file
}

export function saveFixture(filePath, fixture) {
  const others = loadFixtures(filePath).filter((f) => !(f.id === fixture.id && f.scenario === fixture.scenario));
  writeAll(filePath, [...others, fixture]);
  return fixture;
}

/** Take a correction back. Returns the one that was removed, or null. */
export function removeFixture(filePath, scenario, id) {
  const all = loadFixtures(filePath);
  const gone = all.find((f) => f.id === String(id) && f.scenario === scenario);
  if (!gone) return null;
  writeAll(filePath, all.filter((f) => f !== gone));
  return gone;
}

/** The label as the data spells it, or an error that lists the known ones. Catches "APROVE". */
export function knownLabel(label, known, { allowNew = false } = {}) {
  const hit = [...known].find((k) => String(k) === String(label));
  if (hit !== undefined) return hit;
  if (allowNew && label !== undefined && label !== '') return label;
  throw new Error(`"${label}" is not an answer used in this data. Known: ${[...new Set([...known].map(String))].sort().join(', ')}`);
}
