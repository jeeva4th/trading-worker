/* AetherQuant AI Market & Pattern Research Chat Agent */
(function initAetherChat() {
  const chatState = {
    messages: [],
    loading: false,
    lastResponse: null,
    drawerOpen: false
  };

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMarkdown(md) {
    const safe = escHtml(md || '');
    const lines = safe.split(/\r?\n/);
    const out = [];
    let inList = false;
    let inTable = false;
    let tableHeaderDone = false;

    const formatInline = txt =>
      txt
        .replace(/`([^`]+)`/g, '<code class="chat-code">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>');

    const closeAll = () => {
      if (inList) { out.push('</ul>'); inList = false; }
      if (inTable) { out.push('</tbody></table></div>'); inTable = false; tableHeaderDone = false; }
    };

    for (const raw of lines) {
      const line = raw.trimEnd();
      if (/^\|.+\|$/.test(line.trim())) {
        if (inList) { out.push('</ul>'); inList = false; }
        const cells = line.trim().slice(1, -1).split('|').map(c => c.trim());
        if (cells.every(c => /^[-:]+$/.test(c))) {
          tableHeaderDone = true;
          continue;
        }
        if (!inTable) {
          out.push('<div style="overflow-x:auto;margin:6px 0;"><table style="width:100%;border-collapse:collapse;font-size:12px;"><thead><tr>');
          out.push(cells.map(c => `<th style="text-align:left;padding:5px 8px;border-bottom:1px solid rgba(148,163,184,0.25);color:#93c5fd;">${formatInline(c)}</th>`).join(''));
          out.push('</tr></thead><tbody>');
          inTable = true;
        } else {
          out.push('<tr>' + cells.map(c => `<td style="padding:4px 8px;border-bottom:1px solid rgba(148,163,184,0.12);">${formatInline(c)}</td>`).join('') + '</tr>');
        }
      } else if (/^####\s+/.test(line)) {
        closeAll();
        out.push(`<h5 class="chat-h4">${formatInline(line.replace(/^####\s+/, ''))}</h5>`);
      } else if (/^###\s+/.test(line)) {
        closeAll();
        out.push(`<h4 class="chat-h3">${formatInline(line.replace(/^###\s+/, ''))}</h4>`);
      } else if (/^[-*]\s+/.test(line)) {
        if (inTable) { out.push('</tbody></table></div>'); inTable = false; tableHeaderDone = false; }
        if (!inList) { out.push('<ul class="chat-ul">'); inList = true; }
        out.push(`<li>${formatInline(line.replace(/^[-*]\s+/, ''))}</li>`);
      } else if (line.trim() === '') {
        closeAll();
      } else {
        closeAll();
        out.push(`<p class="chat-p">${formatInline(line)}</p>`);
      }
    }
    closeAll();
    return out.join('');
  }

  function getActiveContext() {
    const sym = (window.state && window.state.symbol) || 'XAU/USD';
    const tf = (window.state && window.state.timeframe) || '15m';
    return { symbol: sym, timeframe: tf };
  }

  function renderToolTraceHtml(toolsUsed, thinkingSteps) {
    const toolsHtml = toolsUsed && toolsUsed.length > 0
      ? `<div class="chat-tools-row">
          ${toolsUsed.map(t => `
            <span class="chat-tool-chip" title="${escHtml(t.detail)}">
              <span class="chat-tool-dot ${t.status === 'OK' ? 'ok' : 'skip'}"></span>
              <strong>${escHtml(t.tool)}</strong>
            </span>
          `).join('')}
        </div>`
      : '';
    const thinkHtml = thinkingSteps && thinkingSteps.length > 0
      ? `<details class="chat-thinking-box" open>
          <summary>💭 Agent Thought Process (${thinkingSteps.length} steps)</summary>
          <ul>${thinkingSteps.map(s => `<li>${escHtml(s)}</li>`).join('')}</ul>
        </details>`
      : '';
    return `${toolsHtml}${thinkHtml}`;
  }

  function renderPatternBadgesHtml(patterns) {
    if (!patterns || patterns.length === 0) return '';
    return `
      <div class="chat-pattern-strip">
        ${patterns.map(p => {
          const cls = p.bias === 'BULLISH' ? 'bull' : p.bias === 'BEARISH' ? 'bear' : 'neut';
          return `<span class="chat-pat-pill ${cls}" title="${escHtml(p.status)} · ${p.confidence}%">${escHtml(p.name)} <b>${p.confidence}%</b></span>`;
        }).join('')}
      </div>
    `;
  }

  function renderFollowUpsHtml(followUps) {
    if (!followUps || followUps.length === 0) return '';
    return `
      <div class="chat-followups">
        ${followUps.map(q => `<button type="button" class="chip-btn chat-followup-btn" data-prompt="${escHtml(q)}">↳ ${escHtml(q)}</button>`).join('')}
      </div>
    `;
  }

  function renderMessagesInto(containerId, compact = false) {
    const el = document.getElementById(containerId);
    if (!el) return;

    if (chatState.messages.length === 0) {
      const ctx = getActiveContext();
      el.innerHTML = `
        <div class="chat-empty-state">
          <div class="chat-avatar-lg">AQ</div>
          <h4>AetherQuant Intelligence Agent</h4>
          <p class="muted">Ask anything about <strong>${escHtml(ctx.symbol)}</strong>, global crypto, Gold, Indian indices (NIFTY50, BANKNIFTY, SENSEX), classical chart patterns, Smart-Money FVGs, Liquidity Sweeps, MTF alignment, or your live trades.</p>
        </div>
      `;
      return;
    }

    el.innerHTML = chatState.messages.map((m, idx) => {
      if (m.role === 'user') {
        return `
          <div class="chat-msg user">
            <div class="chat-bubble user">${escHtml(m.content)}</div>
          </div>
        `;
      }

      const meta = m.meta;
      const prevUserMsg = idx > 0 && chatState.messages[idx - 1]?.role === 'user' ? chatState.messages[idx - 1].content : '';
      const showPatterns = Boolean(meta?.quickMetrics?.topPatterns && /pattern|paterm|fvg|sweep|chart|double|triangle|divergence|order block|analyze|explain/i.test(prevUserMsg));
      const badgeCls = meta?.quickMetrics?.action === 'BUY' ? 'buy' : meta?.quickMetrics?.action === 'SELL' ? 'sell' : 'hold';
      const engineLabel = meta?.providerLabel || (meta?.mode === 'HYBRID_LLM_AGENT' ? 'HYBRID AI' : 'QUANT ENGINE');
      return `
        <div class="chat-msg assistant">
          <div class="chat-bubble assistant">
            <div class="chat-msg-head">
              <span class="chat-agent-tag">◈ AETHERQUANT AGENT · ${escHtml(engineLabel.toUpperCase())}</span>
              <div style="display:flex;gap:6px;align-items:center;">
                ${meta?.quickMetrics ? `<span class="chat-verdict-pill ${badgeCls}">${escHtml(meta.quickMetrics.symbol)} ${escHtml(meta.quickMetrics.timeframe)} · ${escHtml(meta.quickMetrics.action === 'HOLD' ? 'WAIT' : meta.quickMetrics.action)} (${meta.quickMetrics.consensusScore}/100)</span>` : ''}
                <button type="button" class="chip-btn chat-copy-btn" data-msg-idx="${idx}" title="Copy response">📋 Copy</button>
              </div>
            </div>
            ${!compact && meta?.quickMetrics?.dataAvailable ? `<div class="mono" style="font-size:11px;padding:6px 8px;margin-bottom:6px;border-radius:6px;background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.16);display:flex;gap:12px;flex-wrap:wrap;"><span><b>$${escHtml(meta.quickMetrics.price)}</b> (${escHtml(meta.quickMetrics.exchangeHint || 'Live')})</span><span>Regime: <b>${escHtml(meta.quickMetrics.regime)}</b></span><span>RSI ${meta.quickMetrics.rsi} · ADX ${meta.quickMetrics.adx} · RVOL ${meta.quickMetrics.rvol}x</span><span>VWAP $${escHtml(meta.quickMetrics.vwap)}</span></div>` : ''}
            ${!compact && (meta?.toolsUsed || meta?.thinkingSteps) ? renderToolTraceHtml(meta.toolsUsed, meta.thinkingSteps) : ''}
            ${showPatterns ? renderPatternBadgesHtml(meta.quickMetrics.topPatterns) : ''}
            <div class="chat-md-body">${renderMarkdown(m.content)}</div>
            ${!compact && meta?.citations?.length ? `<div class="muted mono" style="font-size:10px;margin-top:6px;border-top:1px solid rgba(148,163,184,0.12);padding-top:4px;">Sources: ${meta.citations.map(c => `${escHtml(c.source)} (${escHtml(c.publishedAt.slice(0, 16))})`).join(' · ')}</div>` : ''}
            ${meta?.followUps ? renderFollowUpsHtml(meta.followUps) : ''}
          </div>
        </div>
      `;
    }).join('');

    if (chatState.loading) {
      el.innerHTML += `
        <div class="chat-msg assistant">
          <div class="chat-bubble assistant chat-typing">
            <span class="chat-agent-tag">◈ AGENT THINKING</span>
            <div class="muted">Fetching live candles, running 5-Agent Council, scanning chart &amp; SMC patterns, checking MTF &amp; macro news...</div>
          </div>
        </div>
      `;
    }

    el.querySelectorAll('.chat-followup-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-prompt');
        if (prompt) void askAgent(prompt);
      });
    });

    el.scrollTop = el.scrollHeight;
  }

  function renderSidebarSnapshot() {
    const wrap = document.getElementById('chat-live-snapshot');
    if (!wrap) return;
    const m = chatState.lastResponse?.quickMetrics;
    if (!m) {
      const ctx = getActiveContext();
      wrap.innerHTML = `<div class="muted">Active Context: <strong>${escHtml(ctx.symbol)} (${escHtml(ctx.timeframe)})</strong>. Ask a question to populate live pattern &amp; council telemetry.</div>`;
      return;
    }

    const actionCls = m.action === 'BUY' ? 'green' : m.action === 'SELL' ? 'red' : 'amber';
    const mtfHtml = (m.mtfMatrix || []).map(x => `
      <span class="mtf-chip ${x.bias === 'BULLISH' ? 'bull' : x.bias === 'BEARISH' ? 'bear' : 'neut'}">${escHtml(x.timeframe)} ${x.bias === 'BULLISH' ? '▲' : x.bias === 'BEARISH' ? '▼' : '●'}</span>
    `).join('');

    const votesHtml = (m.councilVotes || []).map(v => `
      <div class="chat-vote-row">
        <span>${escHtml(v.agent)}</span>
        <strong class="${v.vote === 'BUY' ? 'green' : v.vote === 'SELL' ? 'red' : 'muted'}">${escHtml(v.vote)} (${v.confidence}%)</strong>
      </div>
    `).join('');

    const picksHtml = m.watchlistTopPicks && m.watchlistTopPicks.length > 0
      ? `<div class="chat-side-subhead">Top Watchlist Picks</div>` + m.watchlistTopPicks.map(p => `
          <div class="chat-vote-row">
            <span>${escHtml(p.symbol)}</span>
            <strong class="${p.action === 'BUY' ? 'green' : p.action === 'SELL' ? 'red' : 'amber'}">${escHtml(p.action)} ${p.score}</strong>
          </div>
        `).join('')
      : '';

    wrap.innerHTML = `
      <div class="chat-snap-top">
        <div>
          <div class="chat-snap-sym">${escHtml(m.symbol)} · ${escHtml(m.timeframe)}</div>
          <div class="mono" style="font-size:16px;font-weight:700;">${m.price}</div>
        </div>
        <div style="text-align:right;">
          <div class="${actionCls}" style="font-weight:800;font-size:13px;">${escHtml(m.action)} · ${m.consensusScore}/100</div>
          <div class="muted" style="font-size:10px;">${escHtml(m.regime)}</div>
        </div>
      </div>
      <div class="chat-kv-grid mono">
        <div>RSI: <b>${m.rsi}</b></div>
        <div>ADX: <b>${m.adx}</b></div>
        <div>RVOL: <b>${m.rvol}x</b></div>
        <div>Kalman z: <b>${m.kalmanZScore}</b></div>
        <div>VWAP: <b>${m.vwap}</b></div>
        <div>Patterns: <b>${m.patternCount}</b></div>
      </div>
      <div class="chat-side-subhead">Multi-Timeframe Bias</div>
      <div class="mtf-matrix">${mtfHtml}</div>
      <div class="chat-side-subhead">5-Agent Council Votes</div>
      <div class="chat-votes-list">${votesHtml}</div>
      ${picksHtml}
    `;
  }

  function syncAllViews() {
    renderMessagesInto('chat-thread-main', false);
    renderMessagesInto('chat-thread-drawer', true);
    renderSidebarSnapshot();

    const ctx = getActiveContext();
    const badge = document.getElementById('chat-context-pill');
    if (badge) badge.textContent = `${ctx.symbol} · ${ctx.timeframe}`;
  }

  async function askAgent(rawText) {
    const text = String(rawText || '').trim();
    if (!text || chatState.loading) return;

    const ctx = getActiveContext();
    const historyPayload = chatState.messages.slice(-8).map(m => ({ role: m.role, content: m.content }));
    chatState.messages.push({ role: 'user', content: text });
    chatState.loading = true;
    const streamMsg = { role: 'assistant', content: '', meta: null };
    chatState.messages.push(streamMsg);
    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          symbol: ctx.symbol,
          timeframe: ctx.timeframe,
          sessionId: 'web-session',
          history: historyPayload
        })
      });

      if (!res.ok || !res.body) {
        throw new Error('Streaming unavailable');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const p of parts) {
          const line = p.trim();
          if (!line.startsWith('data:')) continue;
          const ev = JSON.parse(line.slice(5).trim());
          if (ev.type === 'tools') {
            streamMsg.meta = { toolsUsed: ev.toolsUsed, thinkingSteps: ev.thinkingSteps, quickMetrics: ev.quickMetrics };
            document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();
          } else if (ev.type === 'chunk') {
            streamMsg.content += ev.text;
            document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();
          } else if (ev.type === 'done') {
            chatState.lastResponse = ev.response;
            streamMsg.content = ev.response.reply;
            streamMsg.meta = ev.response;
          } else if (ev.type === 'error') {
            throw new Error(ev.error);
          }
        }
      }
    } catch (err) {
      streamMsg.content = `Error analyzing market: ${err.message}`;
      streamMsg.meta = null;
    } finally {
      chatState.loading = false;
      document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();
    }
  }

  async function loadAiBrainConfig() {
    try {
      const res = await fetch('/api/chat/config');
      if (!res.ok) return;
      const cfg = await res.json();
      const provEl = document.getElementById('ai-provider-select');
      const keyEl = document.getElementById('ai-api-key');
      const modelEl = document.getElementById('ai-model-name');
      const urlEl = document.getElementById('ai-base-url');
      const badgeEl = document.getElementById('chat-brain-badge');
      const statusEl = document.getElementById('ai-brain-status');
      if (provEl && cfg.provider) provEl.value = cfg.provider;
      if (keyEl && cfg.maskedKey) keyEl.value = cfg.maskedKey;
      if (modelEl && cfg.model) modelEl.value = cfg.model;
      if (urlEl && cfg.baseUrl) urlEl.value = cfg.baseUrl;
      if (badgeEl) {
        badgeEl.textContent = cfg.hasApiKey
          ? `AI LLM: ${cfg.model || cfg.provider}`
          : 'Local Quant Brain';
      }
      if (statusEl) {
        statusEl.textContent = cfg.hasApiKey
          ? `Connected (${cfg.provider}${cfg.model ? ` · ${cfg.model}` : ''}). LLM receives live candle, pattern, and council telemetry on every message.`
          : 'Using built-in Local Compositional Quant Engine (add a Gemini, OpenAI, Groq, or Ollama config for full free-form LLM).';
      }
    } catch {}
  }

  function bindChatControls() {
    const mainInput = document.getElementById('chat-input-main');
    const mainSend = document.getElementById('btn-chat-send-main');
    const drawerInput = document.getElementById('chat-input-drawer');
    const drawerSend = document.getElementById('btn-chat-send-drawer');
    const clearBtn = document.getElementById('btn-chat-clear');
    const brainToggleBtn = document.getElementById('btn-chat-brain-toggle');
    const brainPanel = document.getElementById('chat-brain-panel');
    const brainSaveBtn = document.getElementById('btn-ai-brain-save');
    const fabBtn = document.getElementById('btn-chat-fab');
    const drawerEl = document.getElementById('chat-floating-drawer');
    const closeDrawerBtn = document.getElementById('btn-chat-drawer-close');
    const expandDrawerBtn = document.getElementById('btn-chat-drawer-expand');

    const submitFrom = inputEl => {
      if (!inputEl) return;
      const val = inputEl.value.trim();
      if (!val) return;
      inputEl.value = '';
      void askAgent(val);
    };

    mainSend?.addEventListener('click', () => submitFrom(mainInput));
    mainInput?.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitFrom(mainInput);
      }
    });

    drawerSend?.addEventListener('click', () => submitFrom(drawerInput));
    drawerInput?.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitFrom(drawerInput);
      }
    });

    clearBtn?.addEventListener('click', () => {
      chatState.messages = [];
      chatState.lastResponse = null;
      document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();
    });

    brainToggleBtn?.addEventListener('click', () => {
      if (!brainPanel) return;
      const open = brainPanel.style.display === 'none';
      brainPanel.style.display = open ? 'block' : 'none';
      if (open) void loadAiBrainConfig();
    });

    brainSaveBtn?.addEventListener('click', async () => {
      const payload = {
        provider: document.getElementById('ai-provider-select')?.value || 'auto',
        apiKey: document.getElementById('ai-api-key')?.value || '',
        model: document.getElementById('ai-model-name')?.value || '',
        baseUrl: document.getElementById('ai-base-url')?.value || ''
      };
      const res = await fetch('/api/chat/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        await loadAiBrainConfig();
        if (brainPanel) brainPanel.style.display = 'none';
      }
    });

    void loadAiBrainConfig();

    fabBtn?.addEventListener('click', () => {
      chatState.drawerOpen = !chatState.drawerOpen;
      if (drawerEl) drawerEl.classList.toggle('open', chatState.drawerOpen);
      document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();
      if (chatState.drawerOpen) drawerInput?.focus();
    });

    closeDrawerBtn?.addEventListener('click', () => {
      chatState.drawerOpen = false;
      drawerEl?.classList.remove('open');
    });

    expandDrawerBtn?.addEventListener('click', () => {
      chatState.drawerOpen = false;
      drawerEl?.classList.remove('open');
      if (typeof window.switchView === 'function') window.switchView('chat');
      else document.querySelector('.rail-btn[data-view="chat"]')?.click();
    });

    document.querySelectorAll('[data-chat-prompt]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = btn.getAttribute('data-chat-prompt');
        if (p) void askAgent(p);
      });
    });

    document.querySelectorAll('[data-chat-asset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sym = btn.getAttribute('data-chat-asset');
        const ctx = getActiveContext();
        if (sym) void askAgent(`Analyze ${sym} on ${ctx.timeframe} — patterns, council votes, key levels, and setup`);
      });
    });

    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.chat-copy-btn') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const msg = chatState.messages[idx];
      if (msg && navigator.clipboard) {
        navigator.clipboard.writeText(msg.content || '').then(() => {
          btn.textContent = '✓ Copied';
          setTimeout(() => { btn.textContent = '📋 Copy'; }, 1500);
        }).catch(() => {});
      }
    });

    syncAllViews();
  }

  window.AetherChat = {
    ask: askAgent,
    refreshContext: syncAllViews
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindChatControls);
  } else {
    bindChatControls();
  }
})();
