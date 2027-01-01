function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function statusMeta(status) {
  switch (status) {
    case 'improved':
      return { label: 'IMPROVED', cls: 'st-good' };
    case 'regressed':
      return { label: 'REGRESSED', cls: 'st-bad' };
    case 'fixture_regressed':
      return { label: 'FIXTURE BROKEN', cls: 'st-bad' };
    case 'invariant_violated':
      return { label: 'INVARIANT FAIL', cls: 'st-bad' };
    case 'escalated_human':
      return { label: 'HUMAN QUEUE', cls: 'st-warn' };
    case 'agreed_fail':
      return { label: 'SHARED BLIND SPOT', cls: 'st-warn' };
    default:
      return { label: 'AGREED PASS', cls: 'st-muted' };
  }
}

export function renderTriageHtml({ scenarioMeta, replay, gate, candidateMode = 'safe', interactive = false }) {
  const verdictCls = gate.verdict === 'SHIP' ? 'v-ship' : gate.verdict === 'HOLD' ? 'v-hold' : 'v-esc';
  const baseAcc = (replay.baseline.accuracy * 100).toFixed(1);
  const candAcc = (replay.candidate.accuracy * 100).toFixed(1);
  const deltaStr = `${replay.accuracyDelta >= 0 ? '+' : ''}${(replay.accuracyDelta * 100).toFixed(1)}%`;

  const checksHtml = gate.checks
    .map(
      (c) =>
        `<div class="gate-pill ${c.ok ? 'ok' : 'fail'}">
          <span class="dot"></span>
          <strong>${esc(c.label)}:</strong> ${esc(c.actual)} <span class="lim">(${esc(c.limit)})</span>
        </div>`
    )
    .join('');

  const tierEntries = Object.entries(replay.candidate.tierCounts)
    .map(([k, v]) => `<span class="tier-chip">${esc(k)}: <strong>${v}</strong></span>`)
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
      const lockBadge = r.isLockedFixture ? '<span class="lock-badge">LOCKED FIXTURE</span>' : '';
      const overrideAction = interactive
        ? `<div class="override-bar">
            <input type="text" class="ov-input" placeholder="Expected label (e.g. ${esc(r.expected || 'REVIEW')})" value="${esc(r.expected || '')}" data-ov-id="${esc(r.id)}">
            <button type="button" class="ov-btn" onclick="lockFixture('${esc(r.id)}')">Lock as CI Fixture</button>
          </div>`
        : `<div class="cli-hint">Lock as permanent CI test: <code>npx shadowgate override --scenario ${esc(replay.scenario)} --id ${esc(r.id)} --expect ${esc(r.expected || 'REVIEW')}</code></div>`;

      return `<details class="trace-card ${meta.cls}" ${r.status !== 'agreed_pass' ? 'open' : ''}>
        <summary class="trace-head">
          <span class="trace-id">${esc(r.id)}</span>
          <span class="trace-sum">${esc(r.summary)} ${lockBadge}</span>
          <span class="trace-diff">
            <span class="lbl-base">${esc(r.baseline.label)}</span>
            <span class="arr">&rarr;</span>
            <span class="lbl-cand">${esc(r.candidate.label)}</span>
          </span>
          <span class="st-pill ${meta.cls}">${meta.label}</span>
        </summary>
        <div class="trace-body">
          ${violHtml}
          <div class="trace-grid">
            <div>
              <div class="k">Baseline (${esc(r.baseline.tierUsed)})</div>
              <div class="v">${esc(r.baseline.reason || r.baseline.label)} · ${r.baseline.latencyMs}ms · $${r.baseline.costUsd.toFixed(4)}</div>
            </div>
            <div>
              <div class="k">Candidate Trail (${esc(r.candidate.tierUsed)})</div>
              <div class="v">${esc(trailStr)} · ${r.candidate.latencyMs}ms · $${r.candidate.costUsd.toFixed(4)}</div>
            </div>
          </div>
          <div class="trace-reason"><strong>Candidate rationale:</strong> ${esc(r.candidate.reason || '—')}</div>
          ${overrideAction}
        </div>
      </details>`;
    })
    .join('');

  const modeSwitcher = interactive
    ? `<div class="controls">
        <select id="scSel" onchange="reloadView()">
          <option value="fraud-radar" ${replay.scenario === 'fraud-radar' ? 'selected' : ''}>01 · Payment Fraud Triage</option>
          <option value="store-dissonance" ${replay.scenario === 'store-dissonance' ? 'selected' : ''}>02 · Store Availability Dissonance</option>
          <option value="incident-triage" ${replay.scenario === 'incident-triage' ? 'selected' : ''}>03 · Cloud Incident Triage</option>
        </select>
        <select id="modeSel" onchange="reloadView()">
          <option value="safe" ${candidateMode === 'safe' ? 'selected' : ''}>Candidate: Guardrailed Tiered Router (SHIP)</option>
          <option value="regressed" ${candidateMode === 'regressed' ? 'selected' : ''}>Candidate: Unchecked Aggressive Model (HOLD)</option>
        </select>
      </div>`
    : `<div class="mode-tag">CANDIDATE: ${esc(candidateMode.toUpperCase())}</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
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
    .brand .sub { font-family: var(--mono); font-size: 0.74rem; color: var(--muted); }
    .verdict {
      font-family: var(--mono); font-size: 0.84rem; font-weight: 600; letter-spacing: 0.08em;
      padding: 0.4rem 0.9rem; border-radius: 999px; border: 1px solid transparent;
    }
    .v-ship { background: var(--sage); color: #f6f2e9; }
    .v-hold { background: var(--terra); color: #fffdf8; }
    .v-esc { background: var(--amber); color: #fffdf8; }
    .controls { display: flex; gap: 0.6rem; flex-wrap: wrap; }
    .controls select {
      font-family: var(--mono); font-size: 0.76rem; padding: 0.42rem 0.7rem;
      border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--ink);
    }
    .mode-tag { font-family: var(--mono); font-size: 0.74rem; color: var(--muted); }
    .sc-meta { margin-bottom: 1.15rem; }
    .sc-meta h2 { font-family: var(--serif); font-size: 1.85rem; font-weight: 500; margin: 0 0 0.25rem; }
    .sc-meta p { font-family: var(--mono); font-size: 0.76rem; color: var(--muted); margin: 0; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.8rem; margin-bottom: 1.1rem; }
    .kpi {
      background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 0.85rem 1rem;
    }
    .kpi .k { font-family: var(--mono); font-size: 0.68rem; text-transform: uppercase; letter-spacing: 0.07em; color: var(--muted); }
    .kpi .v { font-family: var(--mono); font-size: 1.25rem; font-weight: 600; margin: 0.25rem 0 0.15rem; }
    .kpi .d { font-size: 0.78rem; color: var(--muted); }
    .gate-strip {
      display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.1rem;
      padding: 0.85rem 1rem; background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    }
    .gate-pill {
      display: inline-flex; align-items: center; gap: 0.4rem;
      font-family: var(--mono); font-size: 0.72rem; padding: 0.28rem 0.65rem; border-radius: 999px;
      border: 1px solid var(--line);
    }
    .gate-pill .dot { width: 7px; height: 7px; border-radius: 50%; }
    .gate-pill.ok { background: var(--sage-bg); border-color: rgba(36, 71, 52, 0.28); color: var(--sage); }
    .gate-pill.ok .dot { background: var(--sage); }
    .gate-pill.fail { background: var(--terra-bg); border-color: rgba(181, 84, 44, 0.35); color: var(--terra); }
    .gate-pill.fail .dot { background: var(--terra); }
    .gate-pill .lim { opacity: 0.75; }
    .tiers-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.55rem; margin-bottom: 1.1rem; font-family: var(--mono); font-size: 0.74rem; color: var(--muted); }
    .tier-chip { background: rgba(255,255,255,0.7); border: 1px solid var(--line); border-radius: 6px; padding: 0.2rem 0.55rem; color: var(--ink); }
    .traces { display: grid; gap: 0.6rem; }
    .trace-card { background: var(--card); border: 1px solid var(--line); border-radius: 11px; overflow: hidden; }
    .trace-card.st-bad { border-color: rgba(181, 84, 44, 0.45); }
    .trace-card.st-good { border-color: rgba(36, 71, 52, 0.38); }
    .trace-head {
      list-style: none; cursor: pointer; padding: 0.8rem 1rem;
      display: grid; grid-template-columns: 74px 1fr auto 130px; gap: 0.85rem; align-items: center;
      font-size: 0.88rem;
    }
    .trace-head::-webkit-details-marker { display: none; }
    .trace-id { font-family: var(--mono); font-size: 0.75rem; color: var(--muted); }
    .trace-sum { font-weight: 500; }
    .trace-diff { font-family: var(--mono); font-size: 0.76rem; white-space: nowrap; }
    .lbl-base { color: var(--muted); }
    .arr { margin: 0 0.3rem; color: var(--muted); }
    .lbl-cand { font-weight: 600; color: var(--ink); }
    .st-pill {
      font-family: var(--mono); font-size: 0.67rem; font-weight: 600; text-align: center;
      padding: 0.22rem 0.5rem; border-radius: 999px; letter-spacing: 0.05em;
    }
    .st-pill.st-good { background: var(--sage-bg); color: var(--sage); }
    .st-pill.st-bad { background: var(--terra-bg); color: var(--terra); }
    .st-pill.st-warn { background: var(--amber-bg); color: var(--amber); }
    .st-pill.st-muted { background: rgba(20,29,23,0.06); color: var(--muted); }
    .lock-badge {
      display: inline-block; margin-left: 0.4rem; font-family: var(--mono); font-size: 0.64rem;
      background: #141d17; color: #f6f2e9; padding: 0.1rem 0.4rem; border-radius: 4px; vertical-align: middle;
    }
    .trace-body { padding: 0.75rem 1rem 0.95rem; border-top: 1px dashed var(--line); font-size: 0.84rem; background: #fbf8f1; }
    .viol-box {
      background: var(--terra-bg); border: 1px solid rgba(181, 84, 44, 0.35); color: #8c3715;
      border-radius: 8px; padding: 0.55rem 0.75rem; margin-bottom: 0.65rem; font-family: var(--mono); font-size: 0.76rem;
    }
    .trace-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.85rem; margin-bottom: 0.55rem; }
    .trace-grid .k { font-family: var(--mono); font-size: 0.68rem; text-transform: uppercase; color: var(--muted); margin-bottom: 0.15rem; }
    .trace-grid .v { font-family: var(--mono); font-size: 0.76rem; }
    .trace-reason { color: #2f3b33; margin-bottom: 0.6rem; }
    .cli-hint { font-family: var(--mono); font-size: 0.72rem; color: var(--muted); }
    .cli-hint code { background: rgba(20,29,23,0.07); padding: 0.14rem 0.35rem; border-radius: 4px; color: var(--ink); }
    .override-bar { display: flex; gap: 0.5rem; align-items: center; }
    .ov-input {
      font-family: var(--mono); font-size: 0.76rem; padding: 0.32rem 0.55rem; border-radius: 6px;
      border: 1px solid var(--line); background: var(--card);
    }
    .ov-btn {
      font-family: var(--mono); font-size: 0.74rem; padding: 0.36rem 0.75rem; border-radius: 6px;
      border: 0; background: var(--ink); color: #f6f2e9; cursor: pointer;
    }
    @media (max-width: 820px) {
      .kpi-grid, .trace-grid { grid-template-columns: 1fr 1fr; }
      .trace-head { grid-template-columns: 64px 1fr; }
    }
  </style>
</head>
<body>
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
      <p>${esc(scenarioMeta.reference)} · ${replay.totalEvents} replayed events · ${replay.lockedFixturesCount} locked human fixtures</p>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="k">Accuracy (Base &rarr; Cand)</div>
        <div class="v">${baseAcc}% &rarr; ${candAcc}%</div>
        <div class="d">Lift: ${deltaStr} · ${replay.counts.improved} improved</div>
      </div>
      <div class="kpi">
        <div class="k">Blockers Caught</div>
        <div class="v">${replay.counts.regressed + replay.counts.fixture_regressed + replay.candidate.invariantViolations}</div>
        <div class="d">${replay.counts.regressed} regressed · ${replay.candidate.invariantViolations} invariant fails</div>
      </div>
      <div class="kpi">
        <div class="k">Candidate Latency</div>
        <div class="v">${replay.candidate.p95LatencyMs} ms</div>
        <div class="d">p95 (p50: ${replay.candidate.p50LatencyMs} ms)</div>
      </div>
      <div class="kpi">
        <div class="k">Cost vs All-Frontier</div>
        <div class="v">${replay.costSavingsVsFrontierPct}% saved</div>
        <div class="d">$${replay.candidate.costPer1kUsd.toFixed(2)} / 1k events</div>
      </div>
    </div>

    <div class="gate-strip">${checksHtml}</div>
    <div class="tiers-bar"><span>Routing breakdown:</span> ${tierEntries}</div>
    <div class="traces">${rowsHtml}</div>
  </div>
  ${
    interactive
      ? `<script>
    function reloadView() {
      const sc = document.getElementById('scSel').value;
      const md = document.getElementById('modeSel').value;
      window.location.href = '/?scenario=' + encodeURIComponent(sc) + '&mode=' + encodeURIComponent(md);
    }
    async function lockFixture(id) {
      const input = document.querySelector('[data-ov-id="' + id + '"]');
      const expected = input ? input.value.trim() : '';
      if (!expected) return;
      const res = await fetch('/api/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario: '${esc(replay.scenario)}', id, expectedDecision: expected })
      });
      if (res.ok) window.location.reload();
    }
  </script>`
      : ''
  }
</body>
</html>`;
}
