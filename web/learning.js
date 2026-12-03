(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function fetchLearningStatus() {
    try {
      const res = await fetch('/api/learning/status');
      if (!res.ok) return;
      const data = await res.json();
      renderLearningCenter(data);
    } catch {
      // Ignore transient network errors
    }
  }

  function renderLearningCenter(data) {
    const stageEl = document.getElementById('lc-loop-stage');
    if (stageEl) stageEl.textContent = `${data.loopStage || 'OBSERVING'} · ${data.totalTradesObserved || 0} Trades`;

    const schedEl = document.getElementById('lc-schedule-line');
    if (schedEl && data.schedule) {
      schedEl.textContent = `1H Auto-Audit: ACTIVE · Next: 20-Review in ${data.schedule.nextReview20} · 50-Deep in ${data.schedule.nextDeepAnalysis50} · 100-Opt in ${data.schedule.nextOptimization100}`;
    }

    // 1. Six Agent Intelligence Scores & Rolling Performance
    const agentsEl = document.getElementById('lc-agents-grid');
    if (agentsEl) {
      const profiles = data.agentProfiles || [];
      agentsEl.innerHTML = profiles.map((p) => {
        const w20 = p.rolling?.w20 ? `${p.rolling.w20.directionalAccuracy}%` : '--';
        const w50 = p.rolling?.w50 ? `${p.rolling.w50.directionalAccuracy}%` : '--';
        const w100 = p.rolling?.w100 ? `${p.rolling.w100.directionalAccuracy}%` : '--';
        const w200 = p.rolling?.w200 ? `${p.rolling.w200.directionalAccuracy}%` : '--';
        const calText = (p.calibration || []).filter(c => c.count > 0).map(c => `${c.bucket}:${c.winRate}%`).join(' | ') || 'Warming up';
        const worstReg = [...(p.byRegime || [])].filter(r => r.decisions >= 1).sort((a, b) => a.accuracy - b.accuracy)[0];
        const topFail = (p.topMistakes || [])[0];
        const failingLine = (worstReg || topFail)
          ? `<div class="mono" style="font-size:10px;color:#fda4af;margin-top:2px;">Failing At: ${worstReg ? `${esc(worstReg.regime)} (${worstReg.accuracy}%)` : '—'}${topFail ? ` · ${esc(topFail.mistake)} (${topFail.count}x)` : ''}</div>`
          : `<div class="mono" style="font-size:10px;color:#6ee7b7;margin-top:2px;">Failing At: None detected</div>`;
        const notes = (p.improvementHistory || []).slice(0, 2).map(n => `<div class="muted" style="font-size:10px;">• ${esc(n)}</div>`).join('');
        return `
          <div style="border:1px solid rgba(148,163,184,0.16);border-radius:8px;padding:8px 10px;background:rgba(15,23,42,0.55);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <strong style="font-size:12px;color:#e2e8f0;">${esc(p.agent)}</strong>
              <span class="qo-tag" style="font-size:11px;">IQ ${p.intelligenceScore}/100</span>
            </div>
            <div class="mono" style="font-size:11px;color:#94a3b8;display:flex;gap:10px;flex-wrap:wrap;">
              <span>Acc: <b style="color:#38bdf8;">${p.directionalAccuracy}%</b> (${p.alignedDecisions})</span>
              <span>PnL: <b class="${p.netPnlContribution >= 0 ? 'green' : 'red'}">$${p.netPnlContribution.toFixed(2)}</b></span>
              <span>Avg R: <b>${p.avgRMultiple}R</b></span>
            </div>
            <div class="mono muted" style="font-size:10px;margin-top:3px;">Rolling (20/50/100/200): ${w20} / ${w50} / ${w100} / ${w200}</div>
            <div class="mono muted" style="font-size:10px;">Calib: ${esc(calText)}</div>
            ${failingLine}
            ${notes}
          </div>
        `;
      }).join('') || '<div class="muted">Awaiting closed trades to build agent intelligence profiles...</div>';
    }

    // 2. Champion vs Challenger
    const champEl = document.getElementById('lc-champion-challenger');
    if (champEl) {
      const ch = data.champion;
      const cl = data.latestChallenger;
      const fmtM = (m) => m
        ? `PF ${m.profitFactor} · Exp $${m.expectancy} · DD ${m.maxDrawdownPercent}% · Sharpe ${m.sharpeRatio} · WR ${m.winRate}% (${m.totalTrades}t)`
        : 'Baseline (no OOS run yet)';
      champEl.innerHTML = `
        <div style="margin-bottom:6px;">
          <span class="qo-log-tag buy">CHAMPION</span>
          <strong style="color:#e2e8f0;">${esc(ch?.versionId || 'v1.0.0')}</strong> (${esc(ch?.label || '')})
          <div class="muted" style="font-size:11px;margin-top:2px;">${fmtM(ch?.metrics)}</div>
        </div>
        <div>
          <span class="qo-log-tag ${cl ? 'score' : ''}">CHALLENGER</span>
          <strong style="color:#e2e8f0;">${esc(cl?.versionId || 'None yet')}</strong> ${cl ? `(${esc(cl.label)})` : ''}
          <div class="muted" style="font-size:11px;margin-top:2px;">${cl ? fmtM(cl.metrics) : 'Run an experiment to evaluate a Challenger on unseen OOS data.'}</div>
          ${cl ? `<div style="margin-top:6px;display:flex;gap:6px;"><button type="button" class="chip-btn" id="btn-lc-approve" data-ver="${esc(cl.versionId)}">✓ Approve &amp; Deploy Challenger</button></div>` : ''}
        </div>
      `;
      const approveBtn = document.getElementById('btn-lc-approve');
      if (approveBtn) {
        approveBtn.onclick = async () => {
          const ver = approveBtn.getAttribute('data-ver');
          const r = await fetch('/api/learning/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ versionId: ver }) });
          const j = await r.json();
          if (j.learningState) renderLearningCenter(j.learningState);
        };
      }
    }

    // 3. Recent Mistakes & Discovered Patterns
    const mistEl = document.getElementById('lc-mistakes-patterns');
    if (mistEl) {
      const mistakes = (data.recentMistakes || []).slice(0, 5).map(m =>
        `<div class="qo-log-row"><span class="qo-log-tag veto">${esc(m.mistakeClass)}</span><span>${esc(m.symbol)} (${esc(m.regime)}): ${esc(m.diagnosis)}</span></div>`
      );
      const patterns = (data.discoveredPatterns || []).slice(0, 5).map(pt =>
        `<div class="qo-log-row"><span class="qo-log-tag buy">PATTERN</span><span>${esc(pt.pattern)} · ${pt.wins}/${pt.occurrences} wins · Avg ${pt.avgR}R · $${pt.netPnl}</span></div>`
      );
      mistEl.innerHTML = [...patterns, ...mistakes].join('') || '<div class="muted">No post-trade diagnoses recorded yet.</div>';
    }

    // 4. Fine-Tuning Experiments & Model Versions (with Rollback)
    const expEl = document.getElementById('lc-experiments-list');
    if (expEl) {
      const exps = (data.experiments || []).slice(0, 6).map(e =>
        `<div class="qo-log-row"><span class="qo-log-tag ${e.promoted ? 'buy' : 'score'}">${esc(e.trigger)}</span><span>${esc(e.symbol)} · ${esc(e.summary)}</span></div>`
      );
      const vers = (data.modelVersions || []).filter(v => v.status !== 'CHAMPION').slice(0, 4).map(v =>
        `<div class="qo-log-row" style="justify-content:space-between;"><span><b>${esc(v.versionId)}</b> [${esc(v.status)}] ${esc(v.notes || '')}</span><button type="button" class="chip-btn lc-rollback-btn" data-ver="${esc(v.versionId)}">↺ Rollback</button></div>`
      );
      expEl.innerHTML = [...exps, ...vers].join('') || '<div class="muted">No optimization experiments run yet.</div>';
      expEl.querySelectorAll('.lc-rollback-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ver = btn.getAttribute('data-ver');
          const r = await fetch('/api/learning/rollback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ versionId: ver }) });
          const j = await r.json();
          if (j.learningState) renderLearningCenter(j.learningState);
        });
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const runBtn = document.getElementById('btn-lc-run-experiment');
    if (runBtn) {
      runBtn.addEventListener('click', async () => {
        runBtn.disabled = true;
        runBtn.textContent = 'Running OOS Experiment...';
        try {
          const res = await fetch('/api/learning/experiment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              symbol: (window.state && window.state.symbol) || 'XAU/USD',
              timeframe: (window.state && window.state.timeframe) || '1h'
            })
          });
          const j = await res.json();
          if (j.learningState) renderLearningCenter(j.learningState);
        } finally {
          runBtn.disabled = false;
          runBtn.textContent = '⚡ Run Walk-Forward Experiment';
        }
      });
    }
    fetchLearningStatus();
    setInterval(() => {
      if (!document.hidden) fetchLearningStatus();
    }, 5000);
  });
})();
