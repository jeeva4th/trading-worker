(function () {
  'use strict';

  function $(id) {
    return document.getElementById(id);
  }

  function getActiveSymbol() {
    const el = $('top-symbol');
    const txt = el ? el.textContent.trim() : '';
    return txt || 'XAU/USD';
  }

  function getActiveTimeframe() {
    const activeBtn = document.querySelector('#tf-buttons .btn-xs.active');
    return (activeBtn && activeBtn.getAttribute('data-tf')) || '1h';
  }

  function fmtPx(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    const v = Number(n);
    if (Math.abs(v) < 10) return v.toFixed(4);
    return v.toFixed(2);
  }

  function fmtNum(n, digits) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    return Number(n).toFixed(digits);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let lastSide = null;
  let skillsLoaded = false;

  async function runEntryPlan(side) {
    lastSide = side;
    const symbol = getActiveSymbol();
    const timeframe = getActiveTimeframe();
    const riskSel = $('entry-plan-risk');
    const riskPercent = riskSel ? Number(riskSel.value) || 0.5 : 0.5;

    const badge = $('entry-plan-verdict');
    const body = $('entry-plan-body');
    if (badge) {
      badge.className = 'tag';
      badge.textContent = 'SCANNING...';
    }
    if (body) {
      body.style.display = 'flex';
      body.innerHTML = `<div class="muted mono" style="font-size:10px;">Evaluating ${escapeHtml(side)} entry for ${escapeHtml(symbol)} (${escapeHtml(timeframe)})...</div>`;
    }

    try {
      const qs = new URLSearchParams({
        symbol,
        timeframe,
        side,
        riskPercent: String(riskPercent)
      });
      const res = await fetch(`/api/trade/entry-plan?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data || !data.plan) {
        throw new Error((data && data.error) || `HTTP ${res.status}`);
      }
      renderEntryPlan(data.plan, timeframe);
    } catch (err) {
      if (badge) {
        badge.className = 'tag bear';
        badge.textContent = 'ERROR';
      }
      if (body) {
        body.innerHTML = `<div class="bear mono" style="font-size:10px;">Failed to load entry plan: ${escapeHtml(err && err.message ? err.message : String(err))}</div>`;
      }
    }
  }

  function renderEntryPlan(plan, timeframe) {
    const badge = $('entry-plan-verdict');
    const body = $('entry-plan-body');
    if (!body) return;

    const verdictClass =
      plan.verdict === 'APPROVED' ? 'bull' : plan.verdict === 'REDUCED_SIZE' ? 'warn' : 'bear';

    if (badge) {
      badge.className = `tag ${verdictClass}`;
      badge.textContent = `${plan.verdict} · ${plan.entryQualityScore}`;
    }

    const rr = plan.riskReward || {};
    const lv = plan.levels || {};
    const sz = plan.sizing || {};
    const fib = lv.optimalPullbackZone || {};
    const checks = Array.isArray(plan.checks) ? plan.checks : [];

    const checksHtml = checks
      .map(c => {
        const icon = c.passed ? '✓' : c.severity === 'HARD_BLOCK' ? '✗' : '⚠';
        const cls = c.passed ? 'bull' : c.severity === 'HARD_BLOCK' ? 'bear' : 'warn';
        return `<div class="ep-check-row" title="${escapeHtml(c.detail)}">
          <span class="${cls} mono" style="font-weight:700;">${icon}</span>
          <span class="sec" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(c.check)}</span>
          <span class="muted mono" style="font-size:9px;">${escapeHtml(c.tool.replace(/-/g, ' ').slice(0, 14))}</span>
        </div>`;
      })
      .join('');

    const blockersHtml =
      Array.isArray(plan.blockReasons) && plan.blockReasons.length > 0
        ? `<div class="ep-alert bear">${plan.blockReasons.map(r => `• ${escapeHtml(r)}`).join('<br/>')}</div>`
        : Array.isArray(plan.warnings) && plan.warnings.length > 0
          ? `<div class="ep-alert warn">${plan.warnings.map(w => `• ${escapeHtml(w)}`).join('<br/>')}</div>`
          : '';

    body.style.display = 'flex';
    body.innerHTML = `
      <div class="ep-meta-strip mono">
        <span class="${plan.side === 'BUY' ? 'bull' : 'bear'}" style="font-weight:700;">${escapeHtml(plan.side)} ${escapeHtml(plan.symbol)}</span>
        <span class="muted">${escapeHtml(timeframe)} · ${escapeHtml(plan.exposurePosture)}</span>
      </div>
      ${blockersHtml}
      <div class="ep-grid">
        <div class="ep-kv"><span class="sec">Entry</span><span class="mono">${fmtPx(lv.entryPrice)}</span></div>
        <div class="ep-kv"><span class="sec">Stop (${fmtNum(lv.stopDistancePct, 2)}%)</span><span class="mono bear">${fmtPx(lv.recommendedStopLoss)}</span></div>
        <div class="ep-kv"><span class="sec">TP1 (1.5R)</span><span class="mono bull">${fmtPx(lv.tp1)}</span></div>
        <div class="ep-kv"><span class="sec">TP2 (2.2R)</span><span class="mono bull">${fmtPx(lv.tp2)}</span></div>
        <div class="ep-kv"><span class="sec">TP3 / BE</span><span class="mono">${fmtPx(lv.tp3)} / ${fmtPx(lv.breakEvenTrigger)}</span></div>
        <div class="ep-kv"><span class="sec">Fib 618–786</span><span class="mono muted">${fmtPx(fib.low)}–${fmtPx(fib.high)}</span></div>
      </div>
      <div class="ep-divider"></div>
      <div class="ep-grid">
        <div class="ep-kv"><span class="sec">Rec Size</span><span class="mono" style="font-weight:700;">${fmtNum(sz.recommendedUnits, 4)} u</span></div>
        <div class="ep-kv"><span class="sec">Risk / Notional</span><span class="mono">$${fmtNum(sz.recommendedRiskUsd, 2)} / $${fmtNum(sz.recommendedNotional, 0)}</span></div>
        <div class="ep-kv"><span class="sec">Net R:R / EV</span><span class="mono ${rr.meetsMinRR ? 'bull' : 'bear'}">1:${fmtNum(rr.netRiskReward, 2)} (${rr.expectedValueR >= 0 ? '+' : ''}${fmtNum(rr.expectedValueR, 2)}R)</span></div>
        <div class="ep-kv"><span class="sec">BE Win Rate</span><span class="mono">${fmtNum(rr.breakevenWinRatePct, 1)}%</span></div>
      </div>
      <div class="ep-sizing-note mono muted" title="${escapeHtml(sz.bindingConstraint || '')}">
        FF ${fmtNum(sz.fixedFractionalUnits, 3)} · ATR ${fmtNum(sz.atrAdjustedUnits, 3)} · ¼Kelly ${fmtNum(sz.quarterKellyUnits, 3)}
      </div>
      <div class="ep-divider"></div>
      <div class="ep-checks">${checksHtml}</div>
    `;
  }

  async function toggleSkillsDrawer() {
    const drawer = $('entry-skills-drawer');
    if (!drawer) return;
    const isOpen = drawer.style.display === 'block';
    if (isOpen) {
      drawer.style.display = 'none';
      return;
    }
    drawer.style.display = 'block';
    if (skillsLoaded) return;

    drawer.innerHTML = '<div class="muted mono" style="font-size:10px;">Loading installed skills...</div>';
    try {
      const res = await fetch('/api/skills');
      const data = await res.json();
      if (!res.ok || !data || !Array.isArray(data.skills)) {
        throw new Error('Could not load skills');
      }
      skillsLoaded = true;
      const btn = $('btn-entry-skills');
      if (btn) btn.textContent = `Skills (${data.totalSkills})`;

      const byCat = {};
      for (const s of data.skills) {
        if (!byCat[s.category]) byCat[s.category] = [];
        byCat[s.category].push(s.name);
      }
      const order = ['TRADE_ENTRY', 'PATTERN_ANALYSIS', 'MARKET_ANALYSIS', 'SMC_LIQUIDITY', 'RISK_MANAGEMENT', 'QUANT_VALIDATION'];
      const rows = order
        .filter(cat => byCat[cat] && byCat[cat].length > 0)
        .map(cat => `<div style="margin-bottom:4px;">
          <div class="mono warn" style="font-size:9px;letter-spacing:0.04em;">${escapeHtml(cat)} (${byCat[cat].length})</div>
          <div class="ep-skill-tags">${byCat[cat].map(n => `<span class="ep-skill-pill">${escapeHtml(n)}</span>`).join('')}</div>
        </div>`)
        .join('');
      drawer.innerHTML = rows || '<div class="muted">No skills found.</div>';
    } catch (err) {
      drawer.innerHTML = `<div class="bear mono" style="font-size:10px;">${escapeHtml(err && err.message ? err.message : 'Error')}</div>`;
    }
  }

  let indTimer = null;

  async function refreshIndication() {
    const symbol = getActiveSymbol();
    const timeframe = getActiveTimeframe();
    const riskSel = $('entry-plan-risk');
    const riskPercent = riskSel ? Number(riskSel.value) || 0.5 : 0.5;

    const badge = $('ind-badge');
    const headline = $('ind-headline');
    if (badge) {
      badge.className = 'ind-badge wait';
      badge.textContent = 'SCANNING';
    }
    if (headline) {
      headline.textContent = `Analyzing ${symbol} (${timeframe}) across all agents, patterns & risk gate...`;
    }

    try {
      const qs = new URLSearchParams({ symbol, timeframe, riskPercent: String(riskPercent) });
      const res = await fetch(`/api/indication?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data || !data.indication) {
        throw new Error((data && data.error) || `HTTP ${res.status}`);
      }
      renderIndication(data.indication);
    } catch (err) {
      if (badge) {
        badge.className = 'ind-badge wait';
        badge.textContent = 'OFFLINE';
      }
      if (headline) {
        headline.textContent = `Indication unavailable: ${err && err.message ? err.message : 'Network error'}`;
      }
    }
  }

  function renderIndication(ind) {
    const badge = $('ind-badge');
    const grade = $('ind-grade');
    const headline = $('ind-headline');
    const pillarsEl = $('ind-pillars');
    const drawer = $('indication-drawer');

    const cls =
      ind.indication === 'STRONG_BUY' || ind.indication === 'BUY'
        ? 'bull'
        : ind.indication === 'STRONG_SELL' || ind.indication === 'SELL'
          ? 'bear'
          : 'wait';

    if (badge) {
      badge.className = `ind-badge ${cls}`;
      badge.textContent = `${ind.indication.replace('_', ' ')} ${ind.confidence}%`;
    }
    if (grade) {
      grade.className = `tag mono ${cls === 'wait' ? '' : cls}`;
      grade.textContent = ind.edgeGrade === 'NO_TRADE' ? 'NO EDGE' : `GRADE ${ind.edgeGrade}`;
    }
    if (headline) {
      headline.textContent = ind.headline;
      headline.title = ind.headline;
    }
    if (pillarsEl && Array.isArray(ind.pillars)) {
      const shortLabels = ['HTF', 'PAT', 'TECH', 'FLOW', 'GATE'];
      pillarsEl.innerHTML = ind.pillars
        .map((p, i) => {
          const pCls =
            p.state === 'BULLISH'
              ? 'bull'
              : p.state === 'BEARISH' || p.state === 'BLOCKED'
                ? 'bear'
                : 'muted';
          return `<span class="ind-pillar-chip ${pCls}" title="${escapeHtml(p.name + ': ' + p.detail)}">${shortLabels[i] || p.name.slice(0, 4)}</span>`;
        })
        .join('');
    }
    if (drawer) {
      const reasonsHtml = (ind.reasonsFor || []).length
        ? ind.reasonsFor.map(r => `<div class="bull">✓ ${escapeHtml(r)}</div>`).join('')
        : '<div class="muted">No strong directional confluence yet.</div>';
      const risksHtml = (ind.risksAndBlockers || []).length
        ? ind.risksAndBlockers.map(r => `<div class="bear">⚠ ${escapeHtml(r)}</div>`).join('')
        : '<div class="bull">No active risk blockers.</div>';
      const plan = ind.actionPlan;
      const levelsHtml = plan
        ? `<div class="ind-plan-row mono">
            <span>Entry <strong>${fmtPx(plan.entry)}</strong></span>
            <span>SL <strong class="bear">${fmtPx(plan.stopLoss)}</strong></span>
            <span>TP1 <strong class="bull">${fmtPx(plan.tp1)}</strong></span>
            <span>TP2 <strong class="bull">${fmtPx(plan.tp2)}</strong></span>
            <span>TP3 <strong>${fmtPx(plan.tp3)}</strong></span>
            <span>Size <strong>${fmtNum(plan.recommendedUnits, 4)} u</strong> ($${fmtNum(plan.riskUsd, 2)} risk)</span>
            <span>Net R:R <strong class="${plan.netRiskReward >= 1.9 ? 'bull' : 'bear'}">1:${fmtNum(plan.netRiskReward, 2)}</strong></span>
          </div>`
        : '<div class="muted mono">Waiting for a clean directional trigger before sizing an entry.</div>';

      drawer.innerHTML = `
        <div class="ind-drawer-grid">
          <div>
            <div class="kpi-label" style="margin-bottom:3px;">Why (${ind.activeSkillsCount || 0} Skills Active · ${escapeHtml(ind.regime)})</div>
            ${reasonsHtml}
          </div>
          <div>
            <div class="kpi-label" style="margin-bottom:3px;">Risks &amp; Guardrails</div>
            ${risksHtml}
          </div>
        </div>
        <div class="ep-divider"></div>
        ${levelsHtml}
      `;
    }
  }

  function scheduleIndicationRefresh() {
    if (indTimer) clearTimeout(indTimer);
    indTimer = setTimeout(() => {
      refreshIndication();
    }, 350);
  }

  function init() {
    const btnBuy = $('btn-entry-plan-buy');
    const btnSell = $('btn-entry-plan-sell');
    const btnSkills = $('btn-entry-skills');
    const riskSel = $('entry-plan-risk');
    const btnIndRefresh = $('btn-ind-refresh');
    const btnIndDetails = $('btn-ind-details');
    const btnIndTelegram = $('btn-ind-telegram');

    if (btnBuy) btnBuy.addEventListener('click', () => runEntryPlan('BUY'));
    if (btnSell) btnSell.addEventListener('click', () => runEntryPlan('SELL'));
    if (btnSkills) btnSkills.addEventListener('click', toggleSkillsDrawer);
    if (btnIndRefresh) btnIndRefresh.addEventListener('click', refreshIndication);
    if (btnIndTelegram) {
      btnIndTelegram.addEventListener('click', async () => {
        const symbol = getActiveSymbol();
        const timeframe = getActiveTimeframe();
        const riskPercent = riskSel ? Number(riskSel.value) || 0.5 : 0.5;
        const orig = btnIndTelegram.textContent;
        btnIndTelegram.textContent = 'Sending...';
        btnIndTelegram.disabled = true;
        try {
          const res = await fetch('/api/indication/telegram', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbol, timeframe, riskPercent })
          });
          const data = await res.json();
          if (res.ok && data && data.ok) {
            btnIndTelegram.textContent = 'Sent ✓';
            btnIndTelegram.title = `Sent ${symbol} (${timeframe}) indication to Telegram`;
          } else {
            btnIndTelegram.textContent = 'TG Err';
            btnIndTelegram.title = (data && data.telegram && data.telegram.reason) || 'Telegram not configured';
          }
        } catch (err) {
          btnIndTelegram.textContent = 'TG Err';
          btnIndTelegram.title = (err && err.message) || 'Network error';
        } finally {
          setTimeout(() => {
            btnIndTelegram.textContent = orig || '✈ TG';
            btnIndTelegram.disabled = false;
          }, 2600);
        }
      });
    }
    if (btnIndDetails) {
      btnIndDetails.addEventListener('click', () => {
        const d = $('indication-drawer');
        if (d) d.style.display = d.style.display === 'none' ? 'block' : 'none';
      });
    }
    if (riskSel) {
      riskSel.addEventListener('change', () => {
        if (lastSide) runEntryPlan(lastSide);
        scheduleIndicationRefresh();
      });
    }

    const topSym = $('top-symbol');
    if (topSym && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => scheduleIndicationRefresh());
      obs.observe(topSym, { childList: true, characterData: true, subtree: true });
    }
    const tfGroup = $('tf-buttons');
    if (tfGroup) {
      tfGroup.addEventListener('click', () => scheduleIndicationRefresh());
    }

    setTimeout(refreshIndication, 600);
    fetch('/api/skills')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d && d.totalSkills && btnSkills) {
          btnSkills.textContent = `Skills (${d.totalSkills})`;
        }
      })
      .catch(() => {});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
