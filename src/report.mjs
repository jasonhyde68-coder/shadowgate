import { createHash } from 'node:crypto';
import { capital, casesBehind, casesLower, count, whyInWords } from './words.mjs';

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const num = (v, show) => (typeof v === 'number' && Number.isFinite(v) ? show(v) : null);
const points = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}`;
const ms = (v) => num(v, (n) => `${n} ms`);
const usd = (v) => num(v, (n) => `$${n.toFixed(4)}`);
/** How many questions are opened above the checks. The rest follow below them. */
const FIRST = 10;
const pct = (v) => (v === null ? '?' : `${(v * 100).toFixed(1)}%`);

function statusMeta(status) {
  switch (status) {
    case 'improved':
      return { label: 'BETTER', cls: 'st-good' };
    case 'regressed':
      return { label: 'WORSE', cls: 'st-bad' };
    case 'fixture_regressed':
      return { label: 'CORRECTION BROKEN', cls: 'st-bad' };
    case 'invariant_violated':
      return { label: 'RULE BROKEN', cls: 'st-bad' };
    case 'escalated_human':
      return { label: 'FOR A PERSON', cls: 'st-warn' };
    case 'agreed_fail':
      return { label: 'BOTH WRONG', cls: 'st-warn' };
    case 'missing_candidate':
      return { label: 'MISSING', cls: 'st-bad' };
    case 'unlabelled_changed':
      return { label: 'CHANGED', cls: 'st-warn' };
    case 'unlabelled_same':
      return { label: 'UNCHANGED', cls: 'st-muted' };
    case 'locked_pass':
      return { label: 'CORRECTION HOLDS', cls: 'st-good' };
    case 'agreed_pass':
      return { label: 'BOTH RIGHT', cls: 'st-muted' };
    case 'maybe_worse':
      return { label: 'LOWER, MAYBE CHANCE', cls: 'st-warn' };
    case 'varies':
      return { label: 'VARIES', cls: 'st-muted' };
    default:
      return { label: String(status), cls: 'st-warn' };
  }
}

const known = (v) => v !== undefined && v !== null;

/** The same command for somebody who reads the report later. Quoted, because a case name can hold anything. */
const quoted = (v) => (/^[\w./:\\-]+$/.test(String(v)) ? String(v) : `"${String(v).replaceAll('"', '\\"')}"`);

const SCRIPT = `
    const scenario = document.body.dataset.scenario;
    const view = document.getElementById('scSel');
    if (view) for (const el of [view, document.getElementById('modeSel')]) el.addEventListener('change', () => {
      location.href = '/?scenario=' + encodeURIComponent(view.value) + '&mode=' + encodeURIComponent(document.getElementById('modeSel').value);
    });
    for (const bar of document.querySelectorAll('.override-bar')) {
      const say = bar.querySelector('.ov-say');
      const send = async (body) => {
        say.textContent = 'Saving…';
        try {
          const res = await fetch('/api/override', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario, id: bar.dataset.id, ...body }) });
          const out = await res.json();
          if (!out.ok) throw new Error(out.error);
          location.reload();
        } catch (err) {
          say.textContent = 'Not saved: ' + err.message;
        }
      };
      bar.querySelector('.ov-btn').addEventListener('click', () => send({ expectedDecision: bar.querySelector('.ov-input').value }));
      bar.querySelector('.ov-undo')?.addEventListener('click', () => send({ remove: true }));
    }
  `;

/** One mark per answer, filled when it was right. Nothing to draw when nobody judged it, or for a single answer. */
function marks(side) {
  if (side.correct === null || side.of < 2 || side.of > 40) return '';
  return `<div class="marks" aria-hidden="true">${'<i class="yes"></i>'.repeat(side.right)}${'<i></i>'.repeat(side.of - side.right)}</div>`;
}

/** What was said, each different answer once, the wrong ones first. */
function saidHtml(side) {
  const said = new Map();
  for (const a of side.answers) {
    if (a.reason && !a.missing) said.set(JSON.stringify([a.label, a.reason]), a);
  }
  const all = [...said.values()].sort((a, b) => Number(b.correct === false) - Number(a.correct === false)).map((a) => `<li><b>${esc(a.label)}</b> ${esc(a.reason)}</li>`);
  return all.length ? `<ul class="said">${all.join('')}</ul>` : '';
}

function answerHtml(title, side) {
  const more = [side.of > 1 ? '' : side.reason, side.trail?.length ? side.trail.map((t) => `${t.tier} (${t.label})`).join(' → ') : '', ms(side.latencyMs), usd(side.costUsd)].filter(Boolean);
  return `<div>
              <div class="k">${title}</div>
              ${marks(side)}
              <div class="v">${esc(side.says)}</div>
              ${side.of > 1 ? saidHtml(side) : ''}
              ${more.length ? `<div class="why">${more.map(esc).join(' · ')}</div>` : ''}
            </div>`;
}

export function renderTriageHtml({ scenarioMeta, replay, gate, notes = [], labels = [], candidateMode = 'safe', interactive = false }) {
  const verdictCls = gate.verdict === 'SHIP' ? 'v-ship' : gate.verdict === 'HOLD' ? 'v-hold' : 'v-esc';
  const own = scenarioMeta.source;

  const why = whyInWords(gate, replay);
  const unsure = gate.checks.filter((c) => c.skipped).length;
  const behind = casesBehind(replay, gate);
  const top = new Map(behind.slice(0, FIRST).map(({ row, short }) => [row, short]));
  const lower = casesLower(replay).map(({ row }) => row).filter((r) => !behind.some((b) => b.row === r));
  const after = new Set([...behind.slice(FIRST).map(({ row }) => row), ...lower, ...replay.rows.filter((r) => !top.has(r))]);

  const more = [
    ...(gate.verdict === 'ESCALATE' ? ['A person has to look at this before it goes out.'] : []),
    ...(gate.checks.some((c) => c.id === 'enough_answers' && !c.ok) ? [`About ${count(replay.repeated.blind.needed, 'answer')} to each question may be needed to notice that.`] : []),
    ...why.also.map((s) => `${capital(s)}.`),
    ...(lower.length ? [`${capital(count(lower.length, top.size ? 'more question' : 'question'))} scored lower, but that can be chance.`] : []),
    ...(gate.verdict === 'SHIP' && !replay.repeated ? ['Each question was asked only once. If the answers vary, a fault can slip through.'] : []),
    ...(gate.verdict === 'SHIP' && unsure ? [`${capital(count(unsure, 'check'))} could not be made, see below.`] : []),
  ];

  const limit = (s) => String(s).replace(/^<= /, 'at most ').replace(/^>= /, 'at least ');
  const state = (c) => (c.skipped ? ['skip', 'not checked'] : c.ok ? ['ok', 'passed'] : c.blocker ? ['fail', 'failed'] : ['warn', 'look']);
  const rank = { fail: 0, warn: 1, ok: 2, skip: 3 };
  const checksHtml = gate.checks
    .map((c) => ({ c, s: state(c) }))
    .sort((a, b) => rank[a.s[0]] - rank[b.s[0]])
    .map(
      ({ c, s }) =>
        `<li class="${s[0]}"><span class="st">${s[1]}</span><strong>${esc(c.label)}</strong><span>${esc(c.actual)}</span><span class="lim">${esc(limit(c.limit))}</span></li>`
    )
    .join('');

  const tiers = Object.entries(replay.candidate.tierCounts);
  const numbers = [
    ['Questions', String(replay.totalEvents)],
    ['Right answers', replay.baseline.accuracy === null && replay.candidate.accuracy === null ? null : `${pct(replay.baseline.accuracy)} → ${pct(replay.candidate.accuracy)}`],
    ['Likely change', replay.interval ? `${points(replay.interval.low)} to ${points(replay.interval.high)} points` : null, '95% interval, for these questions'],
    [replay.repeated ? 'Clearly better' : 'Better', replay.counts.improved ? String(replay.counts.improved) : null],
    ['Human corrections', replay.lockedFixturesCount ? `${replay.lockedFixturesCount - replay.counts.fixture_regressed} of ${replay.lockedFixturesCount} hold` : null],
    ['Speed, 95 of 100', ms(replay.candidate.p95LatencyMs)],
    ['Cost per 1,000', num(replay.candidate.costPer1kUsd, (n) => `$${n.toFixed(2)}`), replay.costSavingsVsFrontierPct === null ? '' : `${replay.costSavingsVsFrontierPct}% less than $${replay.frontierUnitCostUsd} for every question${own ? '' : ' (made-up price)'}`],
  ].filter(([, v]) => v !== null);

  const card = (r, what) => {
    const meta = statusMeta(r.status);
    const violHtml = r.candidate.violations.length
      ? `<div class="viol-box">${r.candidate.violations
          .map((v) => `<strong>${esc(v.code)}:</strong> ${esc(v.message)}`)
          .join('<br>')}</div>`
      : '';
    const options = [...new Set([...labels].map(String))]
      .sort()
      .map((l) => `<option${l === String(r.expected ?? '') ? ' selected' : ''}>${esc(l)}</option>`)
      .join('');
    const command = own
      ? `node bin/shadowgate.mjs override --baseline ${quoted(own.baseline)} --scenario ${quoted(replay.scenario)}${own.fixtures ? ` --fixtures ${quoted(own.fixtures)}` : ''} --id ${quoted(r.id)} --expect`
      : `node bin/shadowgate.mjs override --scenario ${quoted(replay.scenario)} --id ${quoted(r.id)} --expect`;
    const overrideAction = interactive
      ? `<div class="override-bar" data-id="${esc(r.id)}">
            <label>Right answer <select class="ov-input">${options}</select></label>
            <button type="button" class="ov-btn">Lock</button>
            ${r.isLockedFixture ? '<button type="button" class="ov-undo">Take back</button>' : ''}
            <span class="ov-say" role="status"></span>
          </div>`
      : `<details class="cli-hint"><summary>Lock the right answer</summary><code>${esc(command)} &lt;answer&gt;</code></details>`;

    return `<details class="trace-card ${meta.cls}"${what ? ' open' : ''}>
        <summary class="trace-head">
          <span class="name"><span class="trace-id">${esc(r.id)}</span>${r.summary === r.id ? '' : ` <span class="trace-sum">${esc(r.summary)}</span>`}${r.isLockedFixture ? ' <span class="lock-badge">CORRECTED</span>' : ''}${what ? `<span class="what">${esc(what)}</span>` : ''}</span>
          ${what ? '' : `<span class="trace-diff">${esc(r.baseline.says)} <span class="arr">&rarr;</span> <b>${esc(r.candidate.says)}</b></span>`}
          <span class="st-pill ${meta.cls}">${meta.label}</span>
        </summary>
        <div class="trace-body">
          ${violHtml}
          <div class="trace-grid">
            ${answerHtml('Today', r.baseline)}
            ${answerHtml('New version', r.candidate)}
          </div>
          ${known(r.expected) && !interactive ? `<div class="right">Right answer: <b>${esc(r.expected)}</b></div>` : ''}
          ${overrideAction}
        </div>
      </details>`;
  };
  const section = (title, rows) => (rows.length ? `<h2>${title}</h2><div class="traces">${rows.join('')}</div>` : '');
  const topHtml = section(gate.verdict === 'SHIP' ? 'Within your limits, but worth a look' : 'Look at these first', [...top].map(([r, what]) => card(r, what)));
  const restHtml = section(top.size ? `The other ${after.size === 1 ? 'question' : `${after.size} questions`}` : 'All questions', [...after].map((r) => card(r)));

  const modeSwitcher = interactive && !own
    ? `<div class="controls">
        <select id="scSel" aria-label="Example">
          <option value="fraud-radar" ${replay.scenario === 'fraud-radar' ? 'selected' : ''}>01 · Payment Fraud Triage</option>
          <option value="store-dissonance" ${replay.scenario === 'store-dissonance' ? 'selected' : ''}>02 · Store Availability Dissonance</option>
          <option value="incident-triage" ${replay.scenario === 'incident-triage' ? 'selected' : ''}>03 · Cloud Incident Triage</option>
        </select>
        <select id="modeSel" aria-label="New version">
          <option value="safe" ${candidateMode === 'safe' ? 'selected' : ''}>Candidate: Guardrailed Tiered Router (SHIP)</option>
          <option value="regressed" ${candidateMode === 'regressed' ? 'selected' : ''}>Candidate: Unchecked Aggressive Model (HOLD)</option>
        </select>
      </div>`
    : `<div class="mode-tag">${esc(own ? String(scenarioMeta.title).replace(' -> ', ' → ') : `${scenarioMeta.title} · ${candidateMode}`)}</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${interactive ? `script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; connect-src 'self'; ` : ''}base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(gate.verdict)} · ${esc(scenarioMeta.title)} · ShadowGate</title>
  <style>
    :root {
      --bg: #f6f2e9;
      --card: #fffdf8;
      --ink: #141d17;
      --muted: #536056;
      --line: rgba(20, 29, 23, 0.14);
      --sage: #244734;
      --sage-bg: rgba(36, 71, 52, 0.09);
      --terra: #b5542c;
      --terra-bg: rgba(181, 84, 44, 0.10);
      --amber: #8a5a14;
      --amber-bg: rgba(186, 128, 34, 0.11);
      --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --serif: Georgia, "Times New Roman", serif;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--sans); line-height: 1.45; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 1.6rem 1.5rem 3rem; }
    header {
      display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;
      padding-bottom: 1.1rem; border-bottom: 1px solid var(--line); margin-bottom: 1.35rem;
    }
    .brand { font-family: var(--serif); font-size: 1.25rem; }
    h1 { font-family: var(--serif); font-size: 2.3rem; font-weight: 500; line-height: 1.2; margin: 0 0 0.6rem; text-wrap: balance; }
    .verdict { font-weight: 700; }
    .v-ship { color: var(--sage); }
    .v-hold { color: var(--terra); }
    .v-esc { color: var(--amber); }
    .also { font-size: 1.05rem; max-width: 62ch; margin: 0 0 0.3rem; }
    h2 { font-family: var(--serif); font-size: 1.3rem; font-weight: 500; margin: 2rem 0 0.7rem; }
    .controls { display: flex; gap: 0.6rem; flex-wrap: wrap; }
    .controls select {
      font-family: var(--mono); font-size: 0.8rem; padding: 0.42rem 0.7rem;
      border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--ink);
    }
    .mode-tag { font-family: var(--mono); font-size: 0.8rem; color: var(--muted); }
    .numbers { display: flex; flex-wrap: wrap; gap: 1rem 2.6rem; margin: 1.9rem 0 0; padding: 1rem 0; border: solid var(--line); border-width: 1px 0; }
    .numbers dt { font-size: 0.85rem; color: var(--muted); }
    .numbers dd { margin: 0; font-size: 1.2rem; font-weight: 600; }
    .numbers .d { font-size: 0.8rem; font-weight: 400; color: var(--muted); max-width: 16rem; }
    .checks { list-style: none; margin: 0 0 1rem; padding: 0; font-size: 0.9rem; }
    .checks li { display: grid; grid-template-columns: 6.5rem 1.2fr 1.4fr 1fr; gap: 0.9rem; padding: 0.45rem 0; border-bottom: 1px solid var(--line); }
    .checks strong { font-weight: 500; }
    .checks .st { font-weight: 600; }
    .checks .ok .st { color: var(--sage); }
    .checks .fail .st { color: var(--terra); }
    .checks .warn .st { color: var(--amber); }
    .checks .lim, .checks .skip, .checks .skip .st { color: var(--muted); font-weight: 400; }
    .notes { margin: 0 0 1.1rem; padding-left: 1.2rem; font-size: 0.85rem; }
    .tiers { font-size: 0.85rem; color: var(--muted); }
    .traces { display: grid; gap: 0.6rem; }
    .trace-card { background: var(--card); border: 1px solid var(--line); border-radius: 11px; overflow: hidden; }
    .trace-card.st-bad { border-color: rgba(181, 84, 44, 0.45); }
    .trace-card.st-good { border-color: rgba(36, 71, 52, 0.38); }
    .trace-head {
      list-style: none; cursor: pointer; padding: 0.8rem 1rem;
      display: flex; gap: 0.85rem; align-items: center;
      font-size: 0.88rem;
    }
    .trace-head::-webkit-details-marker { display: none; }
    .name { flex: 1; }
    .trace-id { font-weight: 600; }
    .trace-sum { color: var(--muted); }
    .what { display: block; font-size: 1rem; margin-top: 0.15rem; }
    .trace-diff { font-size: 0.85rem; color: var(--muted); max-width: 24rem; }
    .trace-diff b { color: var(--ink); font-weight: 600; }
    .arr { margin: 0 0.2rem; }
    .st-pill {
      flex: 0 0 11.5rem; font-family: var(--mono); font-size: 0.8rem; font-weight: 600; text-align: center;
      padding: 0.22rem 0.5rem; border-radius: 999px; letter-spacing: 0.05em;
    }
    .st-pill.st-good { background: var(--sage-bg); color: var(--sage); }
    .st-pill.st-bad { background: var(--terra-bg); color: var(--terra); }
    .st-pill.st-warn { background: var(--amber-bg); color: var(--amber); }
    .st-pill.st-muted { background: rgba(20,29,23,0.06); color: var(--muted); }
    .lock-badge {
      display: inline-block; margin-left: 0.4rem; font-family: var(--mono); font-size: 0.8rem;
      background: #141d17; color: #f6f2e9; padding: 0.1rem 0.4rem; border-radius: 4px; vertical-align: middle;
    }
    .trace-body { padding: 0.75rem 1rem 0.95rem; border-top: 1px dashed var(--line); font-size: 0.84rem; background: #fbf8f1; }
    .viol-box {
      background: var(--terra-bg); border: 1px solid rgba(181, 84, 44, 0.35); color: #8c3715;
      border-radius: 8px; padding: 0.55rem 0.75rem; margin-bottom: 0.65rem; font-family: var(--mono); font-size: 0.8rem;
    }
    .trace-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.85rem; margin-bottom: 0.55rem; }
    .trace-grid .k { font-weight: 600; margin-bottom: 0.25rem; }
    .marks { display: flex; gap: 3px; margin-bottom: 0.3rem; }
    .marks i { flex: 0 1 1.1rem; height: 0.8rem; border-radius: 2px; border: 1.5px solid var(--terra); }
    .marks .yes { background: var(--sage); border-color: var(--sage); }
    .why { color: var(--muted); }
    .said { margin: 0.35rem 0; padding-left: 1.1rem; }
    .said li, .trace-sum, .why { white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: isolate; }
    .said b { font-family: var(--mono); font-size: 0.75rem; font-weight: 600; }
    .right { margin-bottom: 0.55rem; }
    .cli-hint { color: var(--muted); }
    .cli-hint summary { cursor: pointer; }
    .cli-hint code { display: block; margin-top: 0.35rem; font-family: var(--mono); font-size: 0.8rem; background: rgba(20,29,23,0.07); padding: 0.4rem 0.6rem; border-radius: 4px; color: var(--ink); }
    footer { margin-top: 2rem; font-size: 0.8rem; color: var(--muted); }
    .override-bar { flex-wrap: wrap; display: flex; gap: 0.5rem; align-items: center; }
    .ov-input {
      font-family: var(--mono); font-size: 0.8rem; padding: 0.32rem 0.55rem; border-radius: 6px;
      border: 1px solid var(--line); background: var(--card);
    }
    .ov-btn {
      font-family: var(--mono); font-size: 0.8rem; padding: 0.36rem 0.75rem; border-radius: 6px;
      border: 0; background: var(--ink); color: #f6f2e9; cursor: pointer;
    }
    .ov-undo { font-family: var(--mono); font-size: 0.8rem; padding: 0.36rem 0.75rem; border-radius: 6px; border: 1px solid var(--line); background: none; color: var(--ink); cursor: pointer; }
    .ov-say { color: var(--terra); }
    select { max-width: 100%; }
    header > div, .controls { min-width: 0; max-width: 100%; }
    .name, .trace-diff, .trace-grid > div, .right, .cli-hint code, .viol-box, .checks li > *, .mode-tag, h1, .also, .notes, footer { overflow-wrap: anywhere; min-width: 0; }
    @media (max-width: 820px) {
      h1 { font-size: 1.75rem; }
      .trace-head { flex-direction: column; align-items: flex-start; gap: 0.45rem; }
      .st-pill { flex-basis: auto; }
      .checks li { grid-template-columns: 5.5rem 1fr; gap: 0.1rem 0.9rem; }
      .checks li > :nth-child(n + 3) { grid-column: 2; }
    }
  </style>
</head>
<body data-scenario="${esc(replay.scenario)}">
  <div class="wrap">
    <header>
      <div class="brand">ShadowGate</div>
      ${modeSwitcher}
    </header>

    <h1><span class="verdict ${verdictCls}">${esc(gate.verdict)}:</span> ${esc(why.first)}</h1>
    ${more.map((s) => `<p class="also">${esc(s)}</p>`).join('\n    ')}
    ${topHtml}

    <dl class="numbers">${numbers.map(([k, v, d]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd>${d ? `<dd class="d">${esc(d)}</dd>` : ''}</div>`).join('')}</dl>

    <h2>What was checked</h2>
    <ul class="checks">${checksHtml}</ul>
    ${notes.length ? `<ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    ${tiers.some(([t]) => t !== 'candidate') ? `<p class="tiers">Answered by: ${tiers.map(([k, v]) => `${esc(k)} ${esc(v)}`).join(', ')}</p>` : ''}
    ${restHtml}
    <footer>${esc(scenarioMeta.reference)} · made ${esc(String(replay.generatedAt).slice(0, 16).replace('T', ' '))} UTC</footer>
  </div>
  ${interactive ? `<script>${SCRIPT}</script>` : ''}
</body>
</html>`;
}
