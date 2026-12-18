/*
 * TerminalUI — 5-workspace shell, status strip, Cmd+K palette, registry client.
 *
 * Workspaces collapse the old 12 rail views without dropping any of them:
 *   Trade        -> terminal, tvpro, history
 *   Markets&Scan -> scanner, orderflow, dexshield
 *   Intelligence -> brain, news, chat
 *   Quant        -> analytics, studio
 *   System       -> shell (+ feed parity panel injected here)
 * Existing view panes / JS modules keep working; this layer only owns
 * navigation chrome, the status strip and the palette.
 */
(function () {
  'use strict';

  var WORKSPACES = [
    { id: 'trade', label: 'Trade', views: [
      { id: 'terminal', label: 'Terminal' },
      { id: 'tvpro', label: 'TradingView Pro' },
      { id: 'history', label: 'History' }
    ]},
    { id: 'markets', label: 'Markets & Scan', views: [
      { id: 'scanner', label: 'Scanner' },
      { id: 'orderflow', label: 'Order Flow' },
      { id: 'dexshield', label: 'DEX Shield' }
    ]},
    { id: 'intelligence', label: 'Intelligence', views: [
      { id: 'brain', label: 'AI Council' },
      { id: 'news', label: 'Macro News' },
      { id: 'chat', label: 'Research Chat' }
    ]},
    { id: 'quant', label: 'Quant & Backtest', views: [
      { id: 'analytics', label: 'Analytics' },
      { id: 'studio', label: 'Strategy Studio' }
    ]},
    { id: 'system', label: 'System', views: [
      { id: 'shell', label: 'Shell & Health' }
    ]}
  ];
  var VIEW_TO_WORKSPACE = {};
  WORKSPACES.forEach(function (w) {
    w.views.forEach(function (v) { VIEW_TO_WORKSPACE[v.id] = w.id; });
  });

  var registry = { instruments: [], byAlias: new Map() };
  var currentView = 'terminal';
  var parityTimer = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* ---------- instrument registry client ---------- */
  function loadRegistry() {
    return fetch('/api/instruments')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        registry.instruments = data.instruments || [];
        registry.byAlias.clear();
        registry.instruments.forEach(function (inst) {
          registry.byAlias.set(inst.canonicalId.toUpperCase(), inst);
          (inst.aliases || []).forEach(function (a) { registry.byAlias.set(a.toUpperCase(), inst); });
        });
        return registry.instruments;
      })
      .catch(function () { return []; });
  }
  function instrumentFor(symbol) {
    if (!symbol) return null;
    return registry.byAlias.get(String(symbol).trim().toUpperCase()) || null;
  }
  function formatPrice(symbol, value) {
    var inst = instrumentFor(symbol);
    var dp = inst ? inst.pricePrecision : 2;
    if (!Number.isFinite(Number(value))) return '—';
    return Number(value).toLocaleString('en-US', {
      minimumFractionDigits: dp, maximumFractionDigits: dp
    });
  }

  /* ---------- workspace navigation ---------- */
  function renderSubtabs(workspaceId) {
    var bar = $('workspace-subtabs');
    if (!bar) return;
    var ws = WORKSPACES.find(function (w) { return w.id === workspaceId; });
    if (!ws) { bar.innerHTML = ''; return; }
    bar.innerHTML = ws.views.map(function (v) {
      return '<button type="button" class="subtab' + (v.id === currentView ? ' active' : '') +
        '" data-subview="' + v.id + '">' + esc(v.label) + '</button>';
    }).join('');
    bar.querySelectorAll('[data-subview]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (typeof window.switchAppView === 'function') window.switchAppView(btn.dataset.subview);
      });
    });
  }

  function onViewChange(viewId) {
    currentView = viewId;
    var wsId = VIEW_TO_WORKSPACE[viewId] || 'trade';
    document.querySelectorAll('.rail-btn[data-workspace]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.workspace === wsId);
    });
    renderSubtabs(wsId);
    document.body.dataset.workspace = wsId;
    document.body.dataset.view = viewId;
  }

  function initNav() {
    document.querySelectorAll('.rail-btn[data-workspace]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var ws = WORKSPACES.find(function (w) { return w.id === btn.dataset.workspace; });
        if (!ws) return;
        var target = ws.views.some(function (v) { return v.id === currentView; })
          ? currentView : ws.views[0].id;
        if (typeof window.switchAppView === 'function') window.switchAppView(target);
        else onViewChange(target);
      });
    });
    onViewChange(currentView);
  }

  /* ---------- status strip + parity ---------- */
  function setText(id, text, cls) {
    var el = $(id);
    if (!el) return;
    el.textContent = text;
    if (cls !== undefined) el.className = cls;
  }

  function currentSymbol() {
    return (window.state && window.state.symbol) || 'XAU/USD';
  }
  function currentTimeframe() {
    return (window.state && window.state.timeframe) || '1h';
  }

  function refreshStatusStrip() {
    if (document.hidden) return;
    var symbol = currentSymbol();
    var inst = instrumentFor(symbol);
    setText('strip-symbol', symbol + (inst ? ' · ' + inst.canonicalId : ''));
    setText('strip-venue', inst
      ? inst.exchange.toUpperCase() + ' ' + inst.marketType.replace(/_/g, ' ').toUpperCase() +
        (inst.basisBadge ? ' · BASIS' : '')
      : '—');

    fetch('/api/data/parity-check?symbol=' + encodeURIComponent(symbol) +
          '&timeframe=' + encodeURIComponent(currentTimeframe()))
      .then(function (r) { return r.json(); })
      .then(function (p) {
        if (p && p.lastPrice !== null && p.lastPrice !== undefined) {
          setText('strip-price', formatPrice(symbol, p.lastPrice));
        }
        var dot = $('strip-feed-dot');
        var latency = p ? p.feedLatencyMs : null;
        var stale = !p || p.stale;
        if (dot) dot.className = 'feed-dot ' + (stale ? 'red' : latency > 800 ? 'amber' : 'green');
        setText('strip-latency', latency === null || latency === undefined
          ? '— ms' : Math.round(latency) + ' ms' + (stale ? ' STALE' : ''));
        renderParityPanel(p);
      })
      .catch(function () {
        var dot = $('strip-feed-dot');
        if (dot) dot.className = 'feed-dot red';
        setText('strip-latency', 'feed down');
      });

    fetch('/api/worker/status')
      .then(function (r) { return r.json(); })
      .then(function (s) {
        var running = Boolean(s && s.running && !s.paused);
        setText('strip-worker', running ? 'RUNNING' : 'PAUSED',
          'strip-value mono ' + (running ? 'green' : 'amber'));
        var locked = Boolean(s && s.circuitBreakerTriggered);
        setText('strip-risk', locked ? 'LOCKED' : 'OK',
          'strip-value mono ' + (locked ? 'red' : 'green'));
        if (s && Number.isFinite(Number(s.unrealizedPnlPercent))) {
          var pct = Number(s.unrealizedPnlPercent);
          setText('strip-pnl', (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%',
            'strip-value mono ' + (pct >= 0 ? 'green' : 'red'));
        }
      })
      .catch(function () { /* strip keeps last values */ });
  }

  function renderParityPanel(p) {
    var el = $('parity-panel-body');
    if (!el || !p) return;
    var rows = [
      ['Instrument', p.canonicalId + ' (' + p.symbol + ')'],
      ['Venue', p.venue.exchange + ' · ' + p.venue.marketType + ' · ' + (p.venue.ccxtSymbol || '—')],
      ['TradingView', p.tvSymbol + (p.basisBadge ? '  [BASIS BADGE]' : '')],
      ['Tick / precision', p.tickSize + ' / ' + p.pricePrecision + 'dp (' + p.precisionSource + ')'],
      ['Timezone / session', p.timezone + ' · ' + p.sessionHours.open + '–' + p.sessionHours.close +
        (p.sessionOpen ? ' · OPEN' : ' · CLOSED')],
      ['Last candle', p.candle
        ? new Date(p.candle.time * 1000).toISOString() + '  O ' + p.candle.open +
          ' H ' + p.candle.high + ' L ' + p.candle.low + ' C ' + p.candle.close
        : 'unavailable'],
      ['Spread', p.spreadBps === null ? 'unavailable' : Number(p.spreadBps).toFixed(2) + ' bps'],
      ['Feed latency', p.feedLatencyMs === null ? '—' : Math.round(p.feedLatencyMs) + ' ms via ' + p.source],
      ['Staleness', p.stale ? 'STALE (age ' + (p.tickAgeMs === null ? 'n/a' : p.tickAgeMs + 'ms') +
        ', limit ' + p.staleAfterMs + 'ms)' : 'fresh']
    ];
    el.innerHTML = rows.map(function (r) {
      return '<div class="parity-row"><span>' + esc(r[0]) + '</span><span class="mono">' + esc(r[1]) + '</span></div>';
    }).join('') + (p.warnings && p.warnings.length
      ? '<div class="parity-warnings">' + p.warnings.map(function (w) {
          return '<div>⚠ ' + esc(w) + '</div>';
        }).join('') + '</div>'
      : '<div class="parity-ok">Parity OK — chart venue matches execution venue.</div>');
  }

  /* ---------- Cmd+K palette ---------- */
  var paletteItems = [];
  var paletteIndex = 0;

  function buildPaletteItems() {
    var items = [];
    registry.instruments.forEach(function (inst) {
      items.push({
        label: inst.displayName + '  ' + inst.canonicalId,
        hint: inst.tvSymbol,
        action: function () { selectSymbol(inst.aliases[0]); }
      });
    });
    ['1m', '5m', '15m', '1h', '4h', '1d'].forEach(function (tf) {
      items.push({
        label: 'Timeframe ' + tf.toUpperCase(),
        hint: 'chart interval',
        action: function () { selectTimeframe(tf); }
      });
    });
    WORKSPACES.forEach(function (ws) {
      ws.views.forEach(function (v) {
        items.push({
          label: 'Go to ' + ws.label + ' / ' + v.label,
          hint: 'workspace',
          action: function () {
            if (typeof window.switchAppView === 'function') window.switchAppView(v.id);
          }
        });
      });
    });
    items.push({
      label: 'Emergency Stop (kill switch)',
      hint: 'halts paper worker entries',
      danger: true,
      action: function () {
        if (!window.confirm('Trigger Emergency Stop? Paper worker entries will halt.')) return;
        fetch('/api/worker/emergency-stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Cmd+K emergency stop' })
        }).then(refreshStatusStrip).catch(function () {});
      }
    });
    return items;
  }

  function selectSymbol(symbol) {
    var pill = document.querySelector('#asset-pills .asset-pill[data-sym="' + symbol + '"]');
    if (pill) { pill.click(); return; }
    if (window.state) {
      window.state.symbol = symbol;
      if (typeof window.loadMarket === 'function') void window.loadMarket();
      if (typeof window.syncAssetPills === 'function') window.syncAssetPills();
    }
    if (typeof window.switchAppView === 'function') window.switchAppView('terminal');
  }
  function selectTimeframe(tf) {
    var btn = document.querySelector('#timeframe-pills .seg-btn[data-tf="' + tf + '"]');
    if (btn) { btn.click(); return; }
    if (window.state) {
      window.state.timeframe = tf;
      if (typeof window.loadMarket === 'function') void window.loadMarket();
    }
  }

  function renderPalette(filter) {
    var list = $('palette-list');
    if (!list) return;
    var q = (filter || '').trim().toLowerCase();
    paletteItems = buildPaletteItems().filter(function (it) {
      return !q || it.label.toLowerCase().includes(q) || it.hint.toLowerCase().includes(q);
    }).slice(0, 14);
    paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
    list.innerHTML = paletteItems.map(function (it, i) {
      return '<button type="button" class="palette-item' + (i === paletteIndex ? ' active' : '') +
        (it.danger ? ' danger' : '') + '" data-idx="' + i + '">' +
        '<span>' + esc(it.label) + '</span><span class="palette-hint mono">' + esc(it.hint) + '</span></button>';
    }).join('') || '<div class="palette-empty">No matches</div>';
    list.querySelectorAll('.palette-item').forEach(function (btn) {
      btn.addEventListener('click', function () { runPaletteItem(Number(btn.dataset.idx)); });
    });
  }
  function runPaletteItem(idx) {
    var item = paletteItems[idx];
    closePalette();
    if (item) item.action();
  }
  function openPalette() {
    var overlay = $('cmd-palette');
    if (!overlay) return;
    overlay.classList.add('open');
    paletteIndex = 0;
    var input = $('palette-input');
    if (input) { input.value = ''; input.focus(); }
    renderPalette('');
  }
  function closePalette() {
    var overlay = $('cmd-palette');
    if (overlay) overlay.classList.remove('open');
  }
  function initPalette() {
    document.addEventListener('keydown', function (ev) {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        var overlay = $('cmd-palette');
        if (overlay && overlay.classList.contains('open')) closePalette();
        else openPalette();
      }
      var overlay2 = $('cmd-palette');
      if (!overlay2 || !overlay2.classList.contains('open')) return;
      if (ev.key === 'Escape') closePalette();
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        paletteIndex = Math.min(paletteItems.length - 1, paletteIndex + 1);
        renderPalette($('palette-input') ? $('palette-input').value : '');
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        paletteIndex = Math.max(0, paletteIndex - 1);
        renderPalette($('palette-input') ? $('palette-input').value : '');
      }
      if (ev.key === 'Enter') {
        ev.preventDefault();
        runPaletteItem(paletteIndex);
      }
    });
    var input = $('palette-input');
    if (input) input.addEventListener('input', function () { paletteIndex = 0; renderPalette(input.value); });
    var overlay = $('cmd-palette');
    if (overlay) overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) closePalette();
    });
    var btn = $('btn-cmdk');
    if (btn) btn.addEventListener('click', openPalette);
  }

  function refreshExpectancy() {
    var summary = document.getElementById('expectancy-summary');
    var bucketsEl = document.getElementById('expectancy-buckets');
    if (!summary || !bucketsEl) return;
    fetch('/api/quant/expectancy').then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.ok) { summary.textContent = 'Expectancy unavailable'; return; }
      var sh = d.shadows || {};
      summary.textContent = 'Grade mode ' + d.gradeMode +
        ' | closed ' + ((d.totals && d.totals.trades) || 0) +
        ' | shadow open ' + (sh.open || 0) + ' resolved ' + (sh.resolved || 0) +
        ' | pending retest limits ' + ((d.pendingLimitOrders || []).length) +
        (d.loadWarning ? ' | journal: ' + d.loadWarning : '');
      var rows = (d.buckets || []).map(function (b) {
        return '<tr><td>' + b.key + '</td><td style="text-align:right">' + b.trades +
          '</td><td style="text-align:right">' + (b.winRate * 100).toFixed(1) + '%</td>' +
          '<td style="text-align:right">' + b.expectancyR.toFixed(2) + 'R</td>' +
          '<td style="text-align:right">' + (b.profitFactor === null ? 'n/a' : b.profitFactor.toFixed(2)) + '</td>' +
          '<td>' + (b.disabled ? 'DISABLED' : 'active') + '</td></tr>';
      }).join('');
      bucketsEl.innerHTML = rows
        ? '<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr><th style="text-align:left">Bucket</th><th style="text-align:right">Trades</th><th style="text-align:right">Win</th><th style="text-align:right">Exp</th><th style="text-align:right">PF</th><th style="text-align:left">State</th></tr></thead><tbody>' + rows + '</tbody></table>'
        : '<div class="muted">No graded closed trades yet — buckets appear after paper trades close.</div>';
    }).catch(function () { summary.textContent = 'Expectancy unavailable'; });
  }

  function init() {
    initNav();
    refreshExpectancy();
    var expBtn = document.getElementById('btn-refresh-expectancy');
    if (expBtn) expBtn.addEventListener('click', refreshExpectancy);
    setInterval(refreshExpectancy, 30000);
    initPalette();
    loadRegistry().then(refreshStatusStrip);
    if (parityTimer) clearInterval(parityTimer);
    parityTimer = setInterval(refreshStatusStrip, 5000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshStatusStrip();
    });
  }

  window.TerminalUI = {
    WORKSPACES: WORKSPACES,
    VIEW_TO_WORKSPACE: VIEW_TO_WORKSPACE,
    onViewChange: onViewChange,
    instrumentFor: instrumentFor,
    formatPrice: formatPrice,
    loadRegistry: loadRegistry,
    refreshStatusStrip: refreshStatusStrip,
    openPalette: openPalette,
    isTradeActive: function () {
      return !document.hidden && currentView === 'terminal';
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
