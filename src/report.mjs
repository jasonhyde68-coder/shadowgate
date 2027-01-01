import { createHash } from 'node:crypto';

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const num = (v, show) => (typeof v === 'number' && Number.isFinite(v) ? show(v) : 'not recorded');
const ms = (v) => num(v, (n) => `${n} ms`);
const usd = (v) => num(v, (n) => `$${n.toFixed(4)}`);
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

export function renderTriageHtml({ scenarioMeta, replay, gate, notes = [], labels = [], candidateMode = 'safe', interactive = false }) {
  const verdictCls = gate.verdict === 'SHIP' ? 'v-ship' : gate.verdict === 'HOLD' ? 'v-hold' : 'v-esc';
  const deltaStr = replay.accuracyDelta === null ? 'no right answers recorded' : `${replay.accuracyDelta >= 0 ? '+' : ''}${pct(replay.accuracyDelta)}`;
  const own = scenarioMeta.source;

  const checksHtml = gate.checks
    .map(
      (c) =>
        `<div class="gate-pill ${c.skipped ? 'skip' : c.ok ? 'ok' : c.blocker ? 'fail' : 'warn'}">
          <span class="dot"></span>
          <strong>${esc(c.label)}:</strong> ${c.skipped ? 'not checked, ' : ''}${esc(c.actual)} <span class="lim">(${esc(c.limit)})</span>
        </div>`
    )
    .join('');

  const tierEntries = Object.entries(replay.candidate.tierCounts)
    .map(([k, v]) => `<span class="tier-chip">${esc(k)}: <strong>${esc(v)}</strong></span>`)
    .join('');

  const rowsHtml = replay.rows
    .map((r) => {
      const meta = statusMeta(r.status);
      const trailStr =
        r.candidate.trail && r.candidate.trail.length
          ? r.candidate.trail.map((t) => `${t.tier}(${t.label})`).join(' -> ')
          : `${r.candidate.tierUsed}(${r.candidate.label})`;
      const violHtml = r.candidate.violations.length
        ? `<div class="viol-box">${r.candidate.violations
            .map((v) => `<strong>${esc(v.code)}:</strong> ${esc(v.message)}`)
            .join('<br>')}</div>`
        : '';
      const lockBadge = r.isLockedFixture ? '<span class="lock-badge">CORRECTED</span>' : '';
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
        : `<div class="cli-hint">Lock the right answer: <code>${esc(command)} &lt;answer&gt;</code></div>`;

      return `<details class="trace-card ${meta.cls}" ${['agreed_pass', 'unlabelled_same', 'locked_pass', 'improved', 'varies'].includes(r.status) ? '' : 'open'}>
        <summary class="trace-head">
          <span class="trace-id">${esc(r.id)}</span>
          <span class="trace-sum">${esc(r.summary)} ${lockBadge}</span>
          <span class="trace-diff">
            <span class="lbl-base">${esc(r.baseline.says)}</span>
            <span class="arr">&rarr;</span>
            <span class="lbl-cand">${esc(r.candidate.says)}</span>
          </span>
          <span class="st-pill ${meta.cls}">${meta.label}</span>
        </summary>
        <div class="trace-body">
          ${violHtml}
          <div class="trace-grid">
            <div>
              <div class="k">Baseline (${esc(r.baseline.tierUsed)})</div>
              <div class="v">${esc(r.baseline.reason || r.baseline.label)} · ${ms(r.baseline.latencyMs)} · ${usd(r.baseline.costUsd)}</div>
            </div>
            <div>
              <div class="k">Candidate Trail (${esc(r.candidate.tierUsed)})</div>
              <div class="v">${esc(trailStr)} · ${ms(r.candidate.latencyMs)} · ${usd(r.candidate.costUsd)}</div>
            </div>
          </div>
          <div class="trace-reason"><strong>Candidate rationale:</strong> ${esc(r.candidate.reason || '—')}</div>
          ${overrideAction}
        </div>
      </details>`;
    })
    .join('');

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
    : `<div class="mode-tag">CANDIDATE: ${esc(candidateMode.toUpperCase())}</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${interactive ? `script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; connect-src 'self'; ` : ''}base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ShadowGate · ${esc(scenarioMeta.title)}</title>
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
    .brand { display: flex; align-items: baseline; gap: 0.75rem; }
    .brand h1 { font-family: var(--serif); font-size: 1.6rem; font-weight: 500; margin: 0; }
    .brand .sub { font-family: var(--mono); font-size: 0.8rem; color: var(--muted); }
    .verdict {
      font-family: var(--mono); font-size: 0.84rem; font-weight: 600; letter-spacing: 0.08em;
      padding: 0.4rem 0.9rem; border-radius: 999px; border: 1px solid transparent;
    }
    .v-ship { background: var(--sage); color: #f6f2e9; }
    .v-hold { background: var(--terra); color: #fffdf8; }
    .v-esc { background: var(--amber); color: #fffdf8; }
    .controls { display: flex; gap: 0.6rem; flex-wrap: wrap; }
    .controls select {
      font-family: var(--mono); font-size: 0.8rem; padding: 0.42rem 0.7rem;
      border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--ink);
    }
    .mode-tag { font-family: var(--mono); font-size: 0.8rem; color: var(--muted); }
    .sc-meta { margin-bottom: 1.15rem; }
    .sc-meta h2 { font-family: var(--serif); font-size: 1.85rem; font-weight: 500; margin: 0 0 0.25rem; }
    .sc-meta p { font-family: var(--mono); font-size: 0.8rem; color: var(--muted); margin: 0; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.8rem; margin-bottom: 1.1rem; }
    .kpi {
      background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 0.85rem 1rem;
    }
    .kpi .k { font-family: var(--mono); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.07em; color: var(--muted); }
    .kpi .v { font-family: var(--mono); font-size: 1.25rem; font-weight: 600; margin: 0.25rem 0 0.15rem; }
    .kpi .d { font-size: 0.8rem; color: var(--muted); }
    .gate-strip {
      display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.1rem;
      padding: 0.85rem 1rem; background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    }
    .gate-pill {
      display: inline-flex; align-items: center; gap: 0.4rem;
      font-family: var(--mono); font-size: 0.8rem; padding: 0.28rem 0.65rem; border-radius: 999px;
      border: 1px solid var(--line);
    }
    .gate-pill .dot { width: 7px; height: 7px; border-radius: 50%; }
    .gate-pill.ok { background: var(--sage-bg); border-color: rgba(36, 71, 52, 0.28); color: var(--sage); }
    .gate-pill.ok .dot { background: var(--sage); }
    .gate-pill.fail { background: var(--terra-bg); border-color: rgba(181, 84, 44, 0.35); color: var(--terra); }
    .gate-pill.fail .dot { background: var(--terra); }
    .gate-pill.warn { background: var(--amber-bg); border-color: rgba(138, 90, 20, 0.4); color: var(--amber); }
    .gate-pill.warn .dot { background: var(--amber); }
    .gate-pill.skip { border-style: dashed; color: var(--muted); }
    .gate-pill.skip .dot { border: 1px solid var(--muted); }
    .notes { margin: 0 0 1.1rem; padding-left: 1.2rem; font-size: 0.85rem; }
    .tiers-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.55rem; margin-bottom: 1.1rem; font-family: var(--mono); font-size: 0.8rem; color: var(--muted); }
    .tier-chip { background: rgba(255,255,255,0.7); border: 1px solid var(--line); border-radius: 6px; padding: 0.2rem 0.55rem; color: var(--ink); }
    .traces { display: grid; gap: 0.6rem; }
    .trace-card { background: var(--card); border: 1px solid var(--line); border-radius: 11px; overflow: hidden; }
    .trace-card.st-bad { border-color: rgba(181, 84, 44, 0.45); }
    .trace-card.st-good { border-color: rgba(36, 71, 52, 0.38); }
    .trace-head {
      list-style: none; cursor: pointer; padding: 0.8rem 1rem;
      display: grid; grid-template-columns: 74px 1fr auto 170px; gap: 0.85rem; align-items: center;
      font-size: 0.88rem;
    }
    .trace-head::-webkit-details-marker { display: none; }
    .trace-id { font-family: var(--mono); font-size: 0.8rem; color: var(--muted); }
    .trace-sum { font-weight: 500; }
    .trace-diff { font-family: var(--mono); font-size: 0.8rem; max-width: 24rem; }
    .lbl-base { color: var(--muted); }
    .arr { margin: 0 0.3rem; color: var(--muted); }
    .lbl-cand { font-weight: 600; color: var(--ink); }
    .st-pill {
      font-family: var(--mono); font-size: 0.8rem; font-weight: 600; text-align: center;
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
    .trace-grid .k { font-family: var(--mono); font-size: 0.8rem; text-transform: uppercase; color: var(--muted); margin-bottom: 0.15rem; }
    .trace-grid .v { font-family: var(--mono); font-size: 0.8rem; }
    .trace-reason { color: #2f3b33; margin-bottom: 0.6rem; }
    .cli-hint { font-family: var(--mono); font-size: 0.8rem; color: var(--muted); }
    .cli-hint code { background: rgba(20,29,23,0.07); padding: 0.14rem 0.35rem; border-radius: 4px; color: var(--ink); }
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
    .trace-sum, .trace-id, .trace-diff, .trace-grid .v, .trace-reason, .cli-hint code, .sc-meta h2, .viol-box { overflow-wrap: anywhere; min-width: 0; }
    @media (max-width: 820px) {
      .kpi-grid, .trace-grid { grid-template-columns: 1fr 1fr; }
      .trace-head { grid-template-columns: 64px 1fr; }
    }
  </style>
</head>
<body data-scenario="${esc(replay.scenario)}">
  <div class="wrap">
    <header>
      <div class="brand">
        <h1>ShadowGate</h1>
        <span class="sub">Shadow-Eval · Tiered Escalation · CI Rollout Gate</span>
      </div>
      <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
        ${modeSwitcher}
        <span class="verdict ${verdictCls}">VERDICT: ${esc(gate.verdict)}</span>
      </div>
    </header>

    <div class="sc-meta">
      <h2>${esc(scenarioMeta.title)}</h2>
      <p>${esc(scenarioMeta.reference)} · ${replay.totalEvents} cases · ${replay.lockedFixturesCount} human corrections</p>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="k">Right answers, today &rarr; new</div>
        <div class="v">${pct(replay.baseline.accuracy)} &rarr; ${pct(replay.candidate.accuracy)}</div>
        <div class="d">${deltaStr} · ${replay.counts.improved} better</div>
      </div>
      <div class="kpi">
        <div class="k">Problems</div>
        <div class="v">${replay.rows.filter((x) => statusMeta(x.status).cls === 'st-bad').length}</div>
        <div class="d">${replay.counts.got_worse} worse · ${replay.candidate.invariantViolations} rules broken · ${replay.counts.missing_candidate} missing</div>
      </div>
      <div class="kpi">
        <div class="k">Speed</div>
        <div class="v">${ms(replay.candidate.p95LatencyMs)}</div>
        <div class="d">95 of 100 cases · half: ${ms(replay.candidate.p50LatencyMs)}</div>
      </div>
      <div class="kpi">
        <div class="k">Cost per 1,000 cases</div>
        <div class="v">${num(replay.candidate.costPer1kUsd, (n) => `$${n.toFixed(2)}`)}</div>
        <div class="d">${replay.costSavingsVsFrontierPct === null ? '' : `${replay.costSavingsVsFrontierPct}% less than $${replay.frontierUnitCostUsd} for every case${own ? '' : ' (made-up price)'}`}</div>
      </div>
    </div>

    <div class="gate-strip">${checksHtml}</div>
    ${notes.length ? `<ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <div class="tiers-bar"><span>Answered by:</span> ${tierEntries}</div>
    <div class="traces">${rowsHtml}</div>
  </div>
  ${interactive ? `<script>${SCRIPT}</script>` : ''}
</body>
</html>`;
}
