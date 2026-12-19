/* Market Intelligence Center — Panels A through J */
(function () {
  const state = {
    initialized: false,
    loading: false,
    symbol: 'NIFTY50',
    timeframe: '1h',
    lastData: null,
    abResult: null
  };

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function fmt(v, dec = 2) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    return Number(v).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtPct(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
  }

  function clsPct(v) {
    if (v == null) return 'neu';
    return Number(v) > 0 ? 'pos' : Number(v) < 0 ? 'neg' : 'neu';
  }

  async function apiGet(path) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${path}${sep}_t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function badgeColor(label) {
    const u = String(label || '').toUpperCase();
    if (u.includes('BULL') || u.includes('A+') || u === 'A SETUP' || u === 'CONFIRMED' || u === 'POSITIVE' || u === 'RISK_ON') {
      return 'background:rgba(16,185,129,0.18);color:#34d399;border:1px solid rgba(52,211,153,0.4);';
    }
    if (u.includes('BEAR') || u.includes('HEADWIND') || u.includes('BREAKDOWN') || u.includes('NEGATIVE') || u === 'RISK_OFF') {
      return 'background:rgba(239,68,68,0.18);color:#f87171;border:1px solid rgba(248,113,113,0.4);';
    }
    if (u.includes('UNCERTAIN') || u.includes('EVENT') || u.includes('CAUTION') || u.includes('DIVERGENCE') || u.includes('UNVERIFIED')) {
      return 'background:rgba(245,158,11,0.18);color:#fbbf24;border:1px solid rgba(251,191,36,0.4);';
    }
    return 'background:rgba(148,163,184,0.15);color:#cbd5e1;border:1px solid rgba(148,163,184,0.3);';
  }

  function renderPill(text) {
    return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;${badgeColor(text)}">${esc(text)}</span>`;
  }

  function renderPanelA(global) {
    const items = (global?.items || []).slice(0, 18);
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;font-size:14px;">Panel A: Global Overview</h3>
          ${renderPill(global ? `Score ${global.globalSentimentScore} · ${global.overnightRiskLevel}` : 'UNAVAILABLE')}
        </div>
        <div class="muted" style="font-size:12px;margin-bottom:8px;">${esc(global?.summary || 'Global market data unavailable.')}</div>
        <div style="max-height:240px;overflow:auto;">
          <table class="modern-table" style="font-size:12px;">
            <thead><tr><th>Instrument</th><th>Region</th><th>Price</th><th>Chg %</th><th>NIFTY Corr</th></tr></thead>
            <tbody>
              ${items.length ? items.map(i => `
                <tr>
                  <td><strong>${esc(i.name)}</strong></td>
                  <td><span class="india-badge">${esc(i.region)}</span></td>
                  <td class="mono">${fmt(i.price)}</td>
                  <td class="mono ${clsPct(i.changePercent)}">${fmtPct(i.changePercent)}</td>
                  <td class="mono">${i.correlationWithNifty ?? '—'}</td>
                </tr>
              `).join('') : '<tr><td colspan="5" class="empty-msg">No global market feeds returned.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderPanelB(overview, breadth) {
    const indices = (overview?.coreIndices || []).slice(0, 8);
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;font-size:14px;">Panel B: Indian Market Overview</h3>
          ${renderPill(overview?.marketTrend || 'UNAVAILABLE')}
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px;">
          <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);">
            <div class="muted" style="font-size:11px;">Breadth (NIFTY 50)</div>
            <div class="mono" style="font-size:14px;font-weight:700;">${breadth ? `${breadth.advances} Adv / ${breadth.declines} Dec` : '—'}</div>
          </div>
          <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);">
            <div class="muted" style="font-size:11px;">India VIX</div>
            <div class="mono" style="font-size:14px;font-weight:700;">${overview?.volatilityCondition?.indiaVix != null ? fmt(overview.volatilityCondition.indiaVix) : '—'}</div>
          </div>
          <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);">
            <div class="muted" style="font-size:11px;">NSE Session</div>
            <div class="mono" style="font-size:12px;font-weight:600;">${esc(overview?.nseSession?.session || '—')}</div>
          </div>
        </div>
        <div style="max-height:190px;overflow:auto;">
          <table class="modern-table" style="font-size:12px;">
            <thead><tr><th>Index</th><th>Last</th><th>Chg %</th><th>Source</th></tr></thead>
            <tbody>
              ${indices.map(idx => `
                <tr>
                  <td><strong>${esc(idx.name)}</strong></td>
                  <td class="mono">${fmt(idx.value)}</td>
                  <td class="mono ${clsPct(idx.changePercent)}">${fmtPct(idx.changePercent)}</td>
                  <td><span class="india-badge">${esc(idx.attribution?.freshness || '—')}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderPanelC(institutional, derivs) {
    const fii = institutional?.fiiDiiCash;
    const nifty = derivs?.nifty;
    const bn = derivs?.bankNifty;
    const deals = (institutional?.largeDeals || []).slice(0, 6);
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;font-size:14px;">Panel C: Institutional Flow & Derivatives</h3>
          ${renderPill(nifty?.available ? (nifty.positioningFlows?.dominantFlow || 'OPTIONS LIVE') : 'FEED PARTIAL/EOD')}
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
          <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);">
            <div class="muted" style="font-size:11px;">FII / DII Cash (${esc(fii?.date || 'EOD')})</div>
            ${fii?.available
              ? `<div class="mono" style="font-size:12px;">FII: <span class="${clsPct(fii.fiiNetCr)}">₹${fmt(fii.fiiNetCr, 0)} Cr</span> | DII: <span class="${clsPct(fii.diiNetCr)}">₹${fmt(fii.diiNetCr, 0)} Cr</span></div>`
              : `<div class="muted" style="font-size:11px;">FII/DII EOD unavailable (never fabricated)</div>`}
          </div>
          <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);">
            <div class="muted" style="font-size:11px;">NIFTY / BANKNIFTY Options</div>
            ${nifty?.available
              ? `<div class="mono" style="font-size:12px;">PCR ${nifty.pcrOi ?? '—'} · MaxPain ${nifty.maxPainStrike ?? '—'} · IV ${nifty.atmIv ?? '—'}% ${nifty.ivPercentile != null ? `(P${nifty.ivPercentile})` : ''}</div>`
              : `<div class="muted" style="font-size:11px;">${esc(nifty?.unavailableReason || bn?.unavailableReason || 'Option chain unavailable')}</div>`}
          </div>
        </div>
        ${nifty?.available && nifty.positioningFlows ? `
          <div class="muted" style="font-size:11px;margin-bottom:8px;">
            Call Writing: <strong>${nifty.positioningFlows.callWritingStrikes}</strong> ·
            Put Writing: <strong>${nifty.positioningFlows.putWritingStrikes}</strong> ·
            Short Covering: <strong>${nifty.positioningFlows.shortCoveringStrikes}</strong> ·
            Long Unwinding: <strong>${nifty.positioningFlows.longUnwindingStrikes}</strong>
            <br/>${esc(nifty.positioningFlows.expiryContext)}
          </div>` : ''}
        <div class="muted" style="font-size:11px;">Bulk/Block Deals (${deals.length}): ${deals.length ? deals.map(d => `${esc(d.symbol)} (${esc(d.dealType)} ${esc(d.side)})`).join(', ') : 'None returned'}</div>
      </div>`;
  }

  function renderPanelD(newsIntel) {
    const stories = newsIntel?.topStories || [];
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;font-size:14px;">Panel D: Live News Intelligence</h3>
          ${renderPill(newsIntel ? `${newsIntel.netBias} · Impact ${newsIntel.impactScore}/100` : 'NEUTRAL')}
        </div>
        <div class="muted" style="font-size:12px;margin-bottom:8px;">
          ${esc(newsIntel?.summary || 'Awaiting news feeds.')}
          ${newsIntel?.duplicateCountFiltered ? ` · Filtered ${newsIntel.duplicateCountFiltered} duplicates.` : ''}
        </div>
        <div style="max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:8px;">
          ${stories.length ? stories.map(s => `
            <div style="padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);">
              <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
                <strong style="font-size:12px;">${esc(s.title)}</strong>
                ${renderPill(s.verificationStatus || (s.verified ? 'CONFIRMED' : 'UNVERIFIED'))}
              </div>
              <div class="muted" style="font-size:11px;margin-top:4px;">
                ${esc(s.source)} · ${new Date(s.publishedAt).toLocaleString()} · ${esc(s.classification || s.bias)} (${s.impactScore}/100) · ${esc(s.expectedImpactDuration || 'INTRADAY')}
                ${s.affectedSectors?.length ? ` · Sectors: ${esc(s.affectedSectors.join(', '))}` : ''}
                ${s.affectedIndices?.length ? ` · Indices: ${esc(s.affectedIndices.join(', '))}` : ''}
              </div>
            </div>
          `).join('') : '<div class="empty-msg">No news items collected yet.</div>'}
        </div>
      </div>`;
  }

  function renderPanelEFG(intel) {
    const sent = intel.sentiment;
    const reg = intel.regime;
    const corr = intel.correlations;
    const sectors = intel.sectors?.sectors || [];
    return `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;">
        <div class="glass-card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h3 style="margin:0;font-size:14px;">Panel E: Market Sentiment</h3>
            ${renderPill(`${sent?.label || 'NEUTRAL'} (${sent?.score ?? 0})`)}
          </div>
          <ul style="margin:6px 0 0 16px;padding:0;font-size:12px;line-height:1.5;">
            ${(sent?.drivers || []).map(d => `<li>${esc(d)}</li>`).join('')}
          </ul>
          <div style="margin-top:10px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.08);font-size:11px;">
            <strong>Data Quality:</strong> ${intel.dataQuality?.overallScore ?? 0}/100
            ${(intel.dataQuality?.warnings || []).map(w => `<div style="color:#fbbf24;margin-top:3px;">⚠ ${esc(w)}</div>`).join('')}
          </div>
        </div>

        <div class="glass-card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h3 style="margin:0;font-size:14px;">Panel F: Market Regime & Correlations</h3>
            ${renderPill(reg?.primaryRegime || 'SIDEWAYS')}
          </div>
          <div class="muted" style="font-size:11px;margin-bottom:6px;">
            Active Tags: ${(reg?.activeTags || []).map(t => `<code>${esc(t)}</code>`).join(' ') || '—'} · Confidence: ${reg?.confidence ?? 0}%
          </div>
          <div style="font-size:12px;margin-bottom:6px;"><strong>Recommended Strategies:</strong> ${esc((reg?.recommendedStrategies || []).join(', '))}</div>
          <div style="font-size:12px;margin-bottom:8px;"><strong>Correlation State:</strong> ${esc(corr?.summary || '')}</div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;">
            ${(corr?.graph?.nodes || []).map(n => `<span class="india-badge" title="${esc(n.valueText)}">${esc(n.tier)}: ${esc(n.bias)}</span>`).join('')}
          </div>
        </div>

        <div class="glass-card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h3 style="margin:0;font-size:14px;">Panel G: Sector Rotation</h3>
            ${renderPill(intel.sectors?.strongestToday ? `Lead: ${intel.sectors.strongestToday.sectorName}` : 'NEUTRAL')}
          </div>
          <div style="max-height:180px;overflow:auto;">
            <table class="modern-table" style="font-size:12px;">
              <thead><tr><th>Sector</th><th>Chg %</th><th>RS vs NIFTY</th></tr></thead>
              <tbody>
                ${sectors.slice(0, 10).map(s => `
                  <tr>
                    <td><strong>${esc(s.sectorName)}</strong></td>
                    <td class="mono ${clsPct(s.dayChangePct)}">${fmtPct(s.dayChangePct)}</td>
                    <td class="mono ${clsPct(s.relativeStrengthVsNifty)}">${fmtPct(s.relativeStrengthVsNifty)}</td>
                  </tr>
                `).join('') || '<tr><td colspan="3" class="empty-msg">No sector data.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderPanelH(council) {
    const agents = council?.agents || [];
    const dis = council?.disagreements || [];
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <h3 style="margin:0;font-size:14px;">Panel H: AI Agent Intelligence (9 Specialized Analysts)</h3>
          ${renderPill(council?.finalDecision || 'NO_TRADE')}
        </div>
        <div class="muted" style="font-size:12px;margin-bottom:8px;">${esc(council?.summary || '')}</div>
        ${dis.length ? `<div style="padding:8px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(251,191,36,0.3);margin-bottom:10px;font-size:12px;">
          <strong>Agent Disagreements & Challenges:</strong><br/>${dis.map(d => `• ${esc(d)}`).join('<br/>')}
        </div>` : ''}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;">
          ${agents.map(a => `
            <div style="padding:10px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <strong style="font-size:12px;">#${a.agentNumber} ${esc(a.role)}</strong>
                ${renderPill(`${a.conclusion} (${a.confidence}%)`)}
              </div>
              <div style="font-size:11px;line-height:1.45;">
                ${(a.observations || []).map(o => `<div>• ${esc(o)}</div>`).join('')}
                ${(a.evidence || []).length ? `<div class="muted" style="margin-top:4px;">Evidence: ${esc(a.evidence.join(' | '))}</div>` : ''}
                ${(a.challenges || []).length ? `<div style="color:#fbbf24;margin-top:4px;">Challenge: ${esc(a.challenges.join(' | '))}</div>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      </div>`;
  }

  function renderPanelI(opportunities) {
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
          <div>
            <h3 style="margin:0;font-size:14px;">Panel I: Trade Opportunities (Multi-Factor Discovery)</h3>
            <div class="muted" style="font-size:11px;">Composite score (0–100) is an uncalibrated heuristic, NOT a win probability. NO TRADE is a first-class outcome.</div>
          </div>
          <button type="button" class="btn btn-sm" id="intel-run-ab-btn">Run A/B Intelligence Evaluation</button>
        </div>
        <div id="intel-ab-box" style="margin-bottom:10px;">${state.abResult ? renderAbBox(state.abResult) : ''}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:10px;">
          ${(opportunities || []).map(o => `
            <div style="padding:10px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <strong style="font-size:13px;">${esc(o.instrument)} (${esc(o.timeframe)})</strong>
                <div>${renderPill(o.direction)} ${renderPill(`${o.category} · ${o.compositeScore}/100`)}</div>
              </div>
              <div class="mono" style="font-size:11px;margin-bottom:6px;">
                Entry: ${fmt(o.entryPrice)} (${fmt(o.entryZone?.low)}–${fmt(o.entryZone?.high)}) |
                SL: ${fmt(o.stopLoss)} | T1: ${fmt(o.target1)} | T2: ${fmt(o.target2)} | R:R ${o.riskRewardRatio ? `1:${o.riskRewardRatio}` : '—'}
              </div>
              <div style="font-size:11px;line-height:1.4;">
                <div><strong>Global:</strong> ${esc(o.globalContext)}</div>
                <div><strong>Institutional:</strong> ${esc(o.institutionalContext)}</div>
                <div><strong>Technical:</strong> ${esc(o.technicalConfirmation)}</div>
                ${o.supportingEvidence?.length ? `<div style="color:#34d399;"><strong>Supporting:</strong> ${esc(o.supportingEvidence.slice(0, 3).join(' | '))}</div>` : ''}
                ${o.contradictingEvidence?.length ? `<div style="color:#fbbf24;"><strong>Contradicting:</strong> ${esc(o.contradictingEvidence.slice(0, 3).join(' | '))}</div>` : ''}
                <div class="muted"><strong>Invalidation:</strong> ${esc((o.invalidatingConditions || []).join(' '))}</div>
                <div class="muted"><strong>Quality:</strong> Conf ${o.confidenceAndDataQuality?.confidence ?? 0}% · Data ${o.confidenceAndDataQuality?.dataQualityScore ?? 0}/100</div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>`;
  }

  function renderAbBox(ab) {
    return `
      <div style="padding:10px;border-radius:8px;background:rgba(59,130,246,0.1);border:1px solid rgba(96,165,250,0.35);font-size:12px;">
        <strong>A/B Evaluation (${esc(ab.symbol)} · ${esc(ab.timeframe)} · ${ab.candlesCount} bars):</strong> ${esc(ab.verdict)}
        <div class="mono" style="font-size:11px;margin-top:4px;">
          Baseline A: ${ab.baselineA.trades}t, WR ${ab.baselineA.winRate}%, PF ${ab.baselineA.profitFactor}, MaxDD ${ab.baselineA.maxDrawdownPercent}%, FalseSig ${ab.baselineA.falseSignalRate}%
          <br/>
          Enhanced B: ${ab.enhancedB.trades}t, WR ${ab.enhancedB.winRate}%, PF ${ab.enhancedB.profitFactor}, MaxDD ${ab.enhancedB.maxDrawdownPercent}%, FalseSig ${ab.enhancedB.falseSignalRate}%
        </div>
      </div>`;
  }

  function renderPanelJ(memorySummary) {
    const events = memorySummary?.recentTimeline || [];
    return `
      <div class="glass-card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <h3 style="margin:0;font-size:14px;">Panel J: Intelligence Timeline & Persistent Memory</h3>
          <span class="india-badge">Regimes: ${memorySummary?.totalRegimesLogged ?? 0} · News: ${memorySummary?.totalNewsLogged ?? 0} · Setups: ${memorySummary?.totalSetupsLogged ?? 0}</span>
        </div>
        <div style="max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:6px;">
          ${events.length ? events.map(e => `
            <div style="padding:7px 10px;border-radius:6px;background:rgba(255,255,255,0.03);font-size:12px;display:flex;justify-content:space-between;gap:10px;">
              <div>
                <strong>${esc(e.title)}</strong> — <span class="muted">${esc(e.detail)}</span>
                ${e.agentConclusionChange ? `<div style="color:#93c5fd;font-size:11px;">↳ ${esc(e.agentConclusionChange)}</div>` : ''}
              </div>
              <span class="mono muted" style="white-space:nowrap;font-size:11px;">${new Date(e.timestamp).toLocaleTimeString()}</span>
            </div>
          `).join('') : '<div class="empty-msg">No timeline events recorded yet.</div>'}
        </div>
      </div>`;
  }

  function render() {
    const host = document.getElementById('intelcenter-content');
    if (!host) return;
    if (!state.lastData) {
      host.innerHTML = '<div class="glass-card" style="padding:20px;">Loading Market Intelligence Center across Global, India, Derivatives, News, Correlations, and 9 AI Agents...</div>';
      return;
    }

    const { intel, opportunities, primaryAgentCouncil } = state.lastData;
    host.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:14px;">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:12px;">
          ${renderPanelA(intel.global)}
          ${renderPanelB(intel.indiaOverview, intel.breadth)}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:12px;">
          ${renderPanelC(intel.institutional, intel.derivatives)}
          ${renderPanelD(intel.newsIntel)}
        </div>
        ${renderPanelEFG(intel)}
        ${renderPanelH(primaryAgentCouncil)}
        ${renderPanelI(opportunities)}
        ${renderPanelJ(intel.memorySummary)}
      </div>`;

    document.getElementById('intel-run-ab-btn')?.addEventListener('click', runAbEval);
  }

  async function runAbEval() {
    const btn = document.getElementById('intel-run-ab-btn');
    if (btn) btn.textContent = 'Running A/B Eval...';
    try {
      const sym = state.symbol === 'NIFTY50' ? 'BTC/USDT' : state.symbol;
      state.abResult = await apiPost('/api/intelligence/ab-evaluate', { symbol: sym, timeframe: state.timeframe });
      render();
    } catch (err) {
      const box = document.getElementById('intel-ab-box');
      if (box) box.innerHTML = `<div style="color:#f87171;font-size:12px;">A/B evaluation failed: ${esc(err.message)}</div>`;
    }
  }

  async function refresh(force = false) {
    if (state.loading) return;
    state.loading = true;
    const btn = document.getElementById('intelcenter-refresh-btn');
    if (btn) btn.textContent = 'Refreshing...';
    try {
      state.lastData = await apiGet(`/api/intelligence/center?symbol=${encodeURIComponent(state.symbol)}&timeframe=${encodeURIComponent(state.timeframe)}&refresh=${force}`);
      render();
    } catch (err) {
      const host = document.getElementById('intelcenter-content');
      if (host) host.innerHTML = `<div class="glass-card" style="padding:16px;color:#f87171;">Failed to load Market Intelligence Center: ${esc(err.message)}</div>`;
    } finally {
      state.loading = false;
      if (btn) btn.textContent = 'Refresh Intelligence';
    }
  }

  function init() {
    if (!state.initialized) {
      state.initialized = true;
      document.getElementById('intelcenter-refresh-btn')?.addEventListener('click', () => void refresh(true));
      document.getElementById('intelcenter-symbol')?.addEventListener('change', e => {
        state.symbol = e.target.value;
        void refresh(false);
      });
      document.getElementById('intelcenter-tf')?.addEventListener('change', e => {
        state.timeframe = e.target.value;
        void refresh(false);
      });
    }
    render();
    void refresh(false);
  }

  window.MarketIntelCenter = { init, refresh };
})();
