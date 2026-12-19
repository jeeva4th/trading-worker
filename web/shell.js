/* AetherQuant Next-Gen AI Command Environment */
(function initAetherShell() {
  const prefersReduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const KNOWN_COMMANDS = [
    'help', 'clear', 'cls',
    'aq status', 'aq brain', 'aq scan', 'aq sys', 'aq health',
    'git status -sb', 'git log -n 5 --oneline', 'node -v', 'npm -v',
    'dir', 'ls', 'cd ..', 'whoami', 'hostname', 'tasklist'
  ];

  const shellState = {
    started: false,
    booted: false,
    sysState: 'BOOTING',
    rafId: null,
    telemetryTimer: null,
    phase: 0,
    particles: [],
    cpuHistory: [],
    splitOpen: false,
    activeTabId: 0,
    tabs: [
      { id: 0, title: 'Main Shell', cwd: '', history: [], histIdx: -1, entries: [] },
      { id: 1, title: 'Trading Intel', cwd: '', history: [], histIdx: -1, entries: [] },
      { id: 2, title: 'Dev Console', cwd: '', history: [], histIdx: -1, entries: [] }
    ],
    fsPath: '',
    lastTelemetry: null
  };

  function setSystemState(st) {
    shellState.sysState = st;
    const badge = document.getElementById('shell-state-badge');
    if (badge) {
      badge.textContent = `● ${st}`;
      badge.className = `shell-state-badge ${st}`;
    }
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function stateAccentColor() {
    switch (shellState.sysState) {
      case 'BOOTING': return '#a855f7';
      case 'PROCESSING': return '#fbbf24';
      case 'SUCCESS': return '#10b981';
      case 'WARNING': return '#f59e0b';
      case 'ERROR': return '#ef4444';
      default: return '#38bdf8';
    }
  }

  // --- Atmospheric Canvas Background Engine ---
  function initParticles(w, h) {
    if (shellState.particles.length > 0) return;
    const count = prefersReduced ? 18 : 48;
    for (let i = 0; i < count; i++) {
      shellState.particles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.32,
        vy: (Math.random() - 0.5) * 0.32,
        r: 1 + Math.random() * 1.6,
        depth: 0.4 + Math.random() * 0.8
      });
    }
  }

  function renderBgFrame() {
    const view = document.getElementById('view-shell');
    if (!view || !view.classList.contains('active')) {
      shellState.rafId = null;
      return;
    }

    const canvas = document.getElementById('shell-bg-canvas');
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(300, Math.floor(rect.width || 800));
      const h = Math.max(200, Math.floor(rect.height || 500));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      shellState.phase += prefersReduced ? 0.006 : (shellState.sysState === 'PROCESSING' ? 0.045 : 0.018);
      initParticles(w, h);

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);

      const accent = stateAccentColor();

      // Subtle atmospheric corner glow
      const g = ctx.createRadialGradient(w * 0.25, h * 0.2, 10, w * 0.25, h * 0.2, w * 0.65);
      g.addColorStop(0, shellState.sysState === 'ERROR' ? 'rgba(239, 68, 68, 0.08)' : 'rgba(56, 189, 248, 0.06)');
      g.addColorStop(0.5, 'rgba(168, 85, 247, 0.03)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      // Slowly moving fine digital grid
      const gridSize = 36;
      const offset = (shellState.phase * 8) % gridSize;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = offset; x < w; x += gridSize) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = offset * 0.5; y < h; y += gridSize) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      // Particle network
      const pts = shellState.particles;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        p.x += p.vx * p.depth * (shellState.sysState === 'PROCESSING' ? 2.2 : 1);
        p.y += p.vy * p.depth * (shellState.sysState === 'PROCESSING' ? 2.2 : 1);
        if (p.x < 0) p.x = w;
        if (p.x > w) p.x = 0;
        if (p.y < 0) p.y = h;
        if (p.y > h) p.y = 0;

        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.25 * p.depth;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();

        if (!prefersReduced) {
          for (let j = i + 1; j < pts.length; j++) {
            const q = pts[j];
            const dist = Math.hypot(p.x - q.x, p.y - q.y);
            if (dist < 110) {
              ctx.strokeStyle = accent;
              ctx.globalAlpha = (1 - dist / 110) * 0.11;
              ctx.lineWidth = 0.7;
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              ctx.lineTo(q.x, q.y);
              ctx.stroke();
            }
          }
        }
      }

      // Subtle animated waveform along the bottom
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 12) {
        const y = h - 22 + Math.sin(x * 0.018 + shellState.phase * 2.1) * 7 + Math.cos(x * 0.007 - shellState.phase) * 4;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    shellState.rafId = requestAnimationFrame(renderBgFrame);
  }

  // --- CPU Sparkline Renderer ---
  function renderCpuSparkline() {
    const canvas = document.getElementById('shell-cpu-canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(180, Math.floor(rect.width || 260));
    const h = 58;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const hist = shellState.cpuHistory;
    if (hist.length < 2) return;
    const step = w / Math.max(1, hist.length - 1);

    ctx.beginPath();
    ctx.moveTo(0, h);
    hist.forEach((v, i) => {
      const y = h - 4 - (Math.min(100, Math.max(0, v)) / 100) * (h - 10);
      ctx.lineTo(i * step, y);
    });
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
    ctx.fill();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    hist.forEach((v, i) => {
      const y = h - 4 - (Math.min(100, Math.max(0, v)) / 100) * (h - 10);
      if (i === 0) ctx.moveTo(0, y);
      else ctx.lineTo(i * step, y);
    });
    ctx.stroke();
  }

  // --- Real System Telemetry Poller ---
  async function pollSystemTelemetry() {
    const view = document.getElementById('view-shell');
    if (!view || !view.classList.contains('active')) return;
    try {
      const res = await fetch('/api/system/telemetry');
      if (!res.ok) return;
      const t = await res.json();
      shellState.lastTelemetry = t;

      if (!shellState.tabs[0].cwd && t.cwd) {
        shellState.tabs.forEach(tb => { if (!tb.cwd) tb.cwd = t.cwd; });
        updatePromptCwds();
      }
      if (!shellState.fsPath && t.cwd) {
        shellState.fsPath = t.cwd;
        void loadFileExplorer(t.cwd);
      }

      shellState.cpuHistory.push(t.cpu?.usagePct ?? 0);
      if (shellState.cpuHistory.length > 32) shellState.cpuHistory.shift();
      renderCpuSparkline();

      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('shell-sys-host', t.hostname || 'LOCALHOST');
      setTxt('shell-sys-cpu', `CPU ${t.cpu?.usagePct ?? 0}% (${t.cpu?.cores ?? 0}C)`);
      setTxt('shell-sys-ram', `RAM ${t.memory?.usagePct ?? 0}%`);
      const hrs = Math.floor((t.uptimeSec || 0) / 3600);
      const mins = Math.floor(((t.uptimeSec || 0) % 3600) / 60);
      setTxt('shell-sys-up', `UP ${hrs}h ${mins}m`);
      setTxt('shell-proc-rss', `RSS ${t.memory?.processRssMb ?? 0} MB`);

      const ramBar = document.getElementById('shell-ram-bar');
      if (ramBar) ramBar.style.width = `${t.memory?.usagePct ?? 0}%`;
      setTxt('shell-ram-text', `${t.memory?.usedMb ?? 0} / ${t.memory?.totalMb ?? 0} MB`);

      const kv = document.getElementById('shell-sys-kv');
      if (kv) {
        kv.innerHTML = `
          <div>NODE: <strong style="color:#e2e8f0">${escHtml(t.nodeVersion)}</strong></div>
          <div>HEAP: <strong style="color:#e2e8f0">${t.memory?.heapUsedMb ?? 0} MB</strong></div>
          <div>BOT: <strong style="color:${t.worker?.running ? '#10b981' : '#fbbf24'}">${t.worker?.running ? 'RUNNING' : 'STANDBY'}</strong></div>
          <div>EQUITY: <strong style="color:#38bdf8">$${t.worker?.equity ?? 0}</strong></div>
        `;
      }
    } catch {
      // ignore transient network errors
    }
  }

  async function loadFileExplorer(dirPath) {
    const listEl = document.getElementById('shell-fs-list');
    const pathEl = document.getElementById('shell-fs-path');
    if (!listEl) return;
    try {
      const res = await fetch(`/api/shell/fs?path=${encodeURIComponent(dirPath || '')}`);
      const data = await res.json();
      if (!res.ok) return;
      shellState.fsPath = data.path;
      if (pathEl) pathEl.textContent = data.path;
      listEl.innerHTML = (data.entries || []).map(ent => `
        <div class="shell-fs-item" data-fs-name="${escHtml(ent.name)}" data-fs-dir="${ent.isDir ? '1' : '0'}">
          <span>${ent.isDir ? '📁' : '📄'} ${escHtml(ent.name)}</span>
          <span class="muted">${ent.isDir ? 'DIR' : `${Math.max(1, Math.round(ent.size / 1024))}K`}</span>
        </div>
      `).join('');

      listEl.querySelectorAll('.shell-fs-item').forEach(row => {
        row.addEventListener('click', () => {
          const name = row.getAttribute('data-fs-name');
          const isDir = row.getAttribute('data-fs-dir') === '1';
          if (isDir) {
            const sep = shellState.fsPath.includes('\\') ? '\\' : '/';
            const next = `${shellState.fsPath.replace(/[\\/]+$/, '')}${sep}${name}`;
            void loadFileExplorer(next);
          } else {
            const tab = getActiveTab();
            const sep = shellState.fsPath.includes('\\') ? '\\' : '/';
            void executeCommand(0, `type "${shellState.fsPath}${sep}${name}"`, tab);
          }
        });
      });
    } catch {}
  }

  // --- Terminal Tabs & Output Rendering ---
  function getActiveTab() {
    return shellState.tabs.find(t => t.id === shellState.activeTabId) || shellState.tabs[0];
  }

  function updatePromptCwds() {
    const tab = getActiveTab();
    const el0 = document.getElementById('shell-cwd-0');
    const el1 = document.getElementById('shell-cwd-1');
    if (el0 && tab) el0.textContent = tab.cwd || '~';
    if (el1 && tab) el1.textContent = tab.cwd || '~';
  }

  function renderTabs() {
    const wrap = document.getElementById('shell-tabs');
    if (!wrap) return;
    wrap.innerHTML = shellState.tabs.map(t => `
      <div class="shell-tab ${t.id === shellState.activeTabId ? 'active' : ''}" data-tab-id="${t.id}">
        <span>❯ ${escHtml(t.title)}</span>
      </div>
    `).join('');
    wrap.querySelectorAll('.shell-tab').forEach(el => {
      el.addEventListener('click', () => {
        shellState.activeTabId = Number(el.getAttribute('data-tab-id'));
        renderTabs();
        renderTabOutput(0);
        updatePromptCwds();
      });
    });
  }

  function renderTabOutput(paneIdx = 0) {
    const outEl = document.getElementById(`shell-output-${paneIdx}`);
    if (!outEl) return;
    const tab = getActiveTab();
    const filter = (document.getElementById('shell-search-input')?.value || '').trim().toLowerCase();
    const entries = (tab?.entries || []).filter(e => !filter || e.cmd.toLowerCase().includes(filter) || (e.text || '').toLowerCase().includes(filter));

    outEl.innerHTML = entries.map(e => `
      <div class="shell-entry">
        <div class="shell-entry-cmd">
          <span><strong style="color:#a855f7">${escHtml(e.cwd || '~')}</strong> ❯ <strong style="color:#f8fafc">${escHtml(e.cmd)}</strong></span>
          <span class="muted">${e.ts} · ${e.durationMs ?? 0}ms · <span style="color:${e.ok ? '#10b981' : '#f43f5e'}">${e.ok ? 'OK' : `ERR ${e.exitCode ?? 1}`}</span></span>
        </div>
        ${e.html ? `<div class="shell-entry-body">${e.html}</div>` : ''}
        ${e.text ? `<div class="shell-entry-body">${escHtml(e.text)}</div>` : ''}
        ${e.err ? `<div class="shell-entry-body shell-entry-err">${escHtml(e.err)}</div>` : ''}
      </div>
    `).join('');
    outEl.scrollTop = outEl.scrollHeight;
  }

  function appendEntry(tab, entry, paneIdx = 0) {
    tab.entries.push(entry);
    if (tab.entries.length > 120) tab.entries.shift();
    renderTabOutput(paneIdx);
  }

  function categorizeError(stderr) {
    const s = String(stderr || '').toLowerCase();
    if (s.includes('not recognized') || s.includes('not found')) return 'DIAGNOSTIC [COMMAND NOT FOUND]: Verify binary/command name or PATH.';
    if (s.includes('permission') || s.includes('access is denied')) return 'DIAGNOSTIC [PERMISSION]: Insufficient permissions for target resource.';
    if (s.includes('timeout')) return 'DIAGNOSTIC [TIMEOUT]: Process exceeded 20s limit.';
    return 'DIAGNOSTIC [NON-ZERO EXIT]: Check command syntax or arguments.';
  }

  // --- Built-in AI Quant Commands + Real OS Shell Execution ---
  async function executeCommand(paneIdx, rawCommand, tabOverride) {
    const cmd = String(rawCommand || '').trim();
    if (!cmd) return;
    const tab = tabOverride || getActiveTab();
    if (tab.history[tab.history.length - 1] !== cmd) tab.history.push(cmd);
    tab.histIdx = tab.history.length;

    const lower = cmd.toLowerCase();
    const ts = new Date().toLocaleTimeString([], { hour12: false });

    if (lower === 'clear' || lower === 'cls') {
      tab.entries = [];
      renderTabOutput(paneIdx);
      setSystemState('IDLE');
      return;
    }

    setSystemState('PROCESSING');
    const spinner = document.getElementById(`shell-spinner-${paneIdx}`);
    if (spinner) spinner.style.display = 'inline';

    const t0 = performance.now();
    try {
      if (lower === 'help') {
        const html = `<table class="shell-table">
          <thead><tr><th>COMMAND</th><th>DESCRIPTION</th></tr></thead>
          <tbody>
            <tr><td>aq status</td><td>Live PaperTrader equity, positions, and worker state</td></tr>
            <tr><td>aq brain</td><td>6-Agent Quant Intelligence decision, probabilities &amp; narrative</td></tr>
            <tr><td>aq scan</td><td>Multi-asset confluence &amp; liquidity setup scanner</td></tr>
            <tr><td>aq sys</td><td>Real-time OS CPU, RAM, Node heap, and uptime metrics</td></tr>
            <tr><td>aq health</td><td>Exchange CCXT &amp; server health check</td></tr>
            <tr><td>&lt;any OS command&gt;</td><td>Executes directly in real OS shell (e.g. dir, git status -sb, node -v)</td></tr>
          </tbody>
        </table>`;
        appendEntry(tab, { cmd, cwd: tab.cwd, ts, durationMs: Math.round(performance.now() - t0), ok: true, html }, paneIdx);
        setSystemState('SUCCESS');
        return;
      }

      if (lower === 'aq status' || lower === 'aq health') {
        const [stRes, hRes] = await Promise.all([fetch('/api/worker/status'), fetch('/api/health')]);
        const st = await stRes.json();
        const hl = await hRes.json();
        const html = `<table class="shell-table">
          <thead><tr><th>METRIC</th><th>VALUE</th><th>STATUS</th></tr></thead>
          <tbody>
            <tr><td>Exchange Feed</td><td>${escHtml(hl.exchange || 'binance')}</td><td style="color:#10b981">${hl.ok ? 'CONNECTED' : 'OFFLINE'}</td></tr>
            <tr><td>Worker Loop</td><td>${escHtml(st.symbol)} · ${escHtml(st.timeframe)}</td><td style="color:${st.running ? '#10b981' : '#fbbf24'}">${st.running ? 'RUNNING' : 'STANDBY'}</td></tr>
            <tr><td>Equity / Cash</td><td>$${Number(st.equity || 0).toFixed(2)} / $${Number(st.cashBalance || 0).toFixed(2)}</td><td>${st.positions?.length || 0} OPEN</td></tr>
            <tr><td>Total Trades</td><td>${st.trades?.length || 0}</td><td>REALIZED $${Number(st.realizedPnl || 0).toFixed(2)}</td></tr>
          </tbody>
        </table>`;
        appendEntry(tab, { cmd, cwd: tab.cwd, ts, durationMs: Math.round(performance.now() - t0), ok: true, html }, paneIdx);
        setSystemState('SUCCESS');
        return;
      }

      if (lower === 'aq brain') {
        const res = await fetch('/api/worker/brain');
        const b = await res.json();
        const q = b.quant;
        const rows = (q?.agents6 || []).map(a => `
          <tr>
            <td>${escHtml(a.name)}</td>
            <td style="color:${a.decision === 'BUY' ? '#10b981' : a.decision === 'SELL' || a.decision === 'VETO' ? '#f43f5e' : '#fbbf24'}">${escHtml(a.decision)}</td>
            <td>${a.confidence ?? '--'}%</td>
            <td>${escHtml(a.reason)}</td>
          </tr>`).join('');
        const html = `<div style="margin-bottom:6px;color:#7dd3fc;">${escHtml(q?.narrative?.detailed || b.verdictPanel?.action || '')}</div>
          <table class="shell-table"><thead><tr><th>AGENT</th><th>DECISION</th><th>CONF</th><th>REASON</th></tr></thead><tbody>${rows}</tbody></table>`;
        appendEntry(tab, { cmd, cwd: tab.cwd, ts, durationMs: Math.round(performance.now() - t0), ok: true, html }, paneIdx);
        setSystemState('SUCCESS');
        return;
      }

      if (lower === 'aq scan') {
        const res = await fetch('/api/setups/scan?timeframe=1h');
        const data = await res.json();
        const rows = (data.results || data.setups || []).slice(0, 8).map(r => `
          <tr>
            <td>${escHtml(r.symbol)}</td>
            <td>$${Number(r.price || 0).toFixed(2)}</td>
            <td style="color:${r.signal === 'BUY' ? '#10b981' : r.signal === 'SELL' ? '#f43f5e' : '#fbbf24'}">${escHtml(r.signal || 'HOLD')}</td>
            <td>${r.score ?? 50}/100</td>
          </tr>`).join('');
        const html = `<table class="shell-table"><thead><tr><th>SYMBOL</th><th>PRICE</th><th>SIGNAL</th><th>SCORE</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No setups returned</td></tr>'}</tbody></table>`;
        appendEntry(tab, { cmd, cwd: tab.cwd, ts, durationMs: Math.round(performance.now() - t0), ok: true, html }, paneIdx);
        setSystemState('SUCCESS');
        return;
      }

      if (lower === 'aq sys') {
        await pollSystemTelemetry();
        const t = shellState.lastTelemetry || {};
        const html = `<table class="shell-table">
          <thead><tr><th>SUBSYSTEM</th><th>READING</th></tr></thead>
          <tbody>
            <tr><td>Host / Platform</td><td>${escHtml(t.hostname || '')} · ${escHtml(t.platform || '')}</td></tr>
            <tr><td>CPU Utilization</td><td>${t.cpu?.usagePct ?? 0}% across ${t.cpu?.cores ?? 0} cores (${escHtml(t.cpu?.model || '')})</td></tr>
            <tr><td>Memory</td><td>${t.memory?.usedMb ?? 0} MB / ${t.memory?.totalMb ?? 0} MB (${t.memory?.usagePct ?? 0}%)</td></tr>
            <tr><td>Process RSS / Heap</td><td>${t.memory?.processRssMb ?? 0} MB / ${t.memory?.heapUsedMb ?? 0} MB</td></tr>
          </tbody>
        </table>`;
        appendEntry(tab, { cmd, cwd: tab.cwd, ts, durationMs: Math.round(performance.now() - t0), ok: true, html }, paneIdx);
        setSystemState('SUCCESS');
        return;
      }

      // Real OS Shell Execution
      const res = await fetch('/api/shell/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd, cwd: tab.cwd })
      });
      const out = await res.json();
      if (out.cwd && out.cwd !== tab.cwd) {
        tab.cwd = out.cwd;
        updatePromptCwds();
        void loadFileExplorer(out.cwd);
      }

      const diag = !out.ok && out.stderr ? `${categorizeError(out.stderr)}\n${out.stderr}` : out.stderr;
      appendEntry(tab, {
        cmd,
        cwd: tab.cwd,
        ts,
        durationMs: out.durationMs ?? Math.round(performance.now() - t0),
        ok: Boolean(out.ok),
        exitCode: out.exitCode,
        text: out.stdout || '',
        err: diag || ''
      }, paneIdx);
      setSystemState(out.ok ? 'SUCCESS' : 'ERROR');
    } catch (err) {
      appendEntry(tab, {
        cmd,
        cwd: tab.cwd,
        ts,
        durationMs: Math.round(performance.now() - t0),
        ok: false,
        exitCode: 1,
        err: `Execution error: ${err.message}`
      }, paneIdx);
      setSystemState('ERROR');
    } finally {
      if (spinner) spinner.style.display = 'none';
      setTimeout(() => {
        if (shellState.sysState !== 'PROCESSING') setSystemState('IDLE');
      }, 2200);
    }
  }

  function updateAutocomplete(val) {
    const box = document.getElementById('shell-autocomplete-0');
    if (!box) return;
    const q = val.trim().toLowerCase();
    if (!q) {
      box.style.display = 'none';
      return;
    }
    const matches = KNOWN_COMMANDS.filter(c => c.toLowerCase().startsWith(q) || c.toLowerCase().includes(q)).slice(0, 6);
    if (matches.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'flex';
    box.innerHTML = matches.map(m => `<span class="shell-ac-item" data-ac="${escHtml(m)}">${escHtml(m)}</span>`).join('');
    box.querySelectorAll('.shell-ac-item').forEach(el => {
      el.addEventListener('click', () => {
        const inp = document.getElementById('shell-input-0');
        if (inp) {
          inp.value = el.getAttribute('data-ac') || '';
          inp.focus();
          box.style.display = 'none';
        }
      });
    });
  }

  function runBootSequence() {
    if (shellState.booted) return;
    shellState.booted = true;
    setSystemState('BOOTING');
    const tab = getActiveTab();
    const bootLines = [
      'AETHER-OS // QUANTUM COMMAND KERNEL v4.2',
      '[OK] Atmospheric GPU Particle Engine initialized',
      '[OK] Real-Time OS Telemetry & Process Monitor online',
      '[OK] 6-Agent Quant Council & PaperTrader bridge ready',
      'Type `help` for AI Quant commands or any native OS command.'
    ];
    appendEntry(tab, {
      cmd: 'boot --init-aether-shell',
      cwd: tab.cwd || '~',
      ts: new Date().toLocaleTimeString([], { hour12: false }),
      durationMs: 12,
      ok: true,
      text: bootLines.join('\n')
    }, 0);
    setTimeout(() => setSystemState('IDLE'), 900);
  }

  function startShell() {
    if (!shellState.started) {
      shellState.started = true;
      renderTabs();
      runBootSequence();
    }
    if (!shellState.rafId) shellState.rafId = requestAnimationFrame(renderBgFrame);
    void pollSystemTelemetry();
    if (!shellState.telemetryTimer) {
      shellState.telemetryTimer = setInterval(pollSystemTelemetry, 2500);
    }
    document.getElementById('shell-input-0')?.focus();
  }

  document.addEventListener('DOMContentLoaded', () => {
    [0, 1].forEach(paneIdx => {
      const inp = document.getElementById(`shell-input-${paneIdx}`);
      if (!inp) return;
      inp.addEventListener('input', () => {
        if (paneIdx === 0) updateAutocomplete(inp.value);
      });
      inp.addEventListener('keydown', e => {
        const tab = getActiveTab();
        if (e.key === 'Enter') {
          const val = inp.value;
          inp.value = '';
          if (paneIdx === 0) updateAutocomplete('');
          void executeCommand(paneIdx, val, tab);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (tab.histIdx > 0) {
            tab.histIdx -= 1;
            inp.value = tab.history[tab.histIdx] || '';
          } else if (tab.history.length > 0 && tab.histIdx === -1) {
            tab.histIdx = tab.history.length - 1;
            inp.value = tab.history[tab.histIdx] || '';
          }
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (tab.histIdx < tab.history.length - 1) {
            tab.histIdx += 1;
            inp.value = tab.history[tab.histIdx] || '';
          } else {
            tab.histIdx = tab.history.length;
            inp.value = '';
          }
        } else if (e.key === 'Tab' && paneIdx === 0) {
          e.preventDefault();
          const first = document.querySelector('#shell-autocomplete-0 .shell-ac-item');
          if (first) {
            inp.value = first.getAttribute('data-ac') || inp.value;
            updateAutocomplete('');
          }
        } else if (e.ctrlKey && e.key.toLowerCase() === 'l') {
          e.preventDefault();
          tab.entries = [];
          renderTabOutput(paneIdx);
        }
      });
    });

    document.getElementById('shell-search-input')?.addEventListener('input', () => renderTabOutput(0));

    document.getElementById('btn-shell-new-tab')?.addEventListener('click', () => {
      const id = Date.now();
      const baseCwd = getActiveTab()?.cwd || '';
      shellState.tabs.push({ id, title: `Session ${shellState.tabs.length + 1}`, cwd: baseCwd, history: [], histIdx: -1, entries: [] });
      shellState.activeTabId = id;
      renderTabs();
      renderTabOutput(0);
      updatePromptCwds();
    });

    document.getElementById('btn-shell-split')?.addEventListener('click', e => {
      shellState.splitOpen = !shellState.splitOpen;
      const p1 = document.getElementById('shell-pane-1');
      if (p1) p1.style.display = shellState.splitOpen ? 'flex' : 'none';
      e.target.classList.toggle('active', shellState.splitOpen);
      if (shellState.splitOpen) renderTabOutput(1);
    });

    document.getElementById('btn-shell-intel-toggle')?.addEventListener('click', e => {
      const grid = document.getElementById('shell-main-grid');
      if (!grid) return;
      const hidden = grid.classList.toggle('no-intel');
      e.target.classList.toggle('active', !hidden);
    });

    document.getElementById('btn-shell-export')?.addEventListener('click', () => {
      const tab = getActiveTab();
      const txt = (tab?.entries || []).map(e => `[${e.ts}] ${e.cwd} > ${e.cmd}\n${e.text || ''}${e.err ? '\nERR: ' + e.err : ''}`).join('\n---\n');
      const blob = new Blob([txt], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `aether-shell-${Date.now()}.log`;
      a.click();
    });

    document.getElementById('btn-shell-fs-up')?.addEventListener('click', () => {
      if (!shellState.fsPath) return;
      const parts = shellState.fsPath.replace(/[\\/]+$/, '').split(/[\\/]/);
      if (parts.length > 1) {
        parts.pop();
        const up = parts.join(shellState.fsPath.includes('\\') ? '\\' : '/') || '/';
        void loadFileExplorer(up.endsWith(':') ? up + '\\' : up);
      }
    });

    document.querySelectorAll('[data-aq-cmd]').forEach(btn => {
      btn.addEventListener('click', () => {
        const c = btn.getAttribute('data-aq-cmd');
        if (c) void executeCommand(0, c);
      });
    });

    const fsBtn = document.getElementById('btn-shell-fullscreen');
    const ws = document.getElementById('shell-workspace') || document.getElementById('view-shell');
    if (fsBtn && ws) {
      fsBtn.addEventListener('click', async () => {
        if (document.fullscreenElement === ws) {
          try { await document.exitFullscreen(); } catch {}
          ws.classList.remove('is-fullscreen');
        } else if (ws.classList.contains('is-fullscreen')) {
          ws.classList.remove('is-fullscreen');
        } else {
          ws.classList.add('is-fullscreen');
          if (ws.requestFullscreen) { try { await ws.requestFullscreen(); } catch {} }
        }
        fsBtn.textContent = (document.fullscreenElement === ws || ws.classList.contains('is-fullscreen')) ? '✕ Exit' : '⛶ Fullscreen';
      });
    }
  });

  window.AetherShell = {
    start: startShell,
    exec: cmd => executeCommand(0, cmd)
  };
})();
