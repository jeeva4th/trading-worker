/* AetherQuant Brain Cockpit Visualizer
   Renders the Neural Shell 3D Torus, Model-Book Edge Oscillator, R:R Depth Curve,
   Multi-Asset Fill Arrival Matrix, Kalman State-Space Filter, Live Execution Stream,
   Quant Inventory Bars, Thought Trace, and Inventory Phase Portrait. */
(function initAetherQuantBrain() {
  const prefersReduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const brainState = {
    data: null,
    activeModelSymbol: null,
    modelProfile: null,
    torusAngleY: 0.45,
    torusAngleX: 0.52,
    zoom: 1.0,
    paused: false,
    intensity: prefersReduced ? 'reduced' : 'balanced',
    layers: { particles: true, electrons: true, tethers: true, zones: true },
    narrativeLevel: 'quick',
    hitTargets: [],
    selectedNode: null,
    eventShockwaves: [],
    lastEventKey: '',
    sweepAngle: 0,
    phaseTime: 0,
    dragging: false,
    lastMouseX: 0,
    lastMouseY: 0,
    axisLocked: false,
    pulseStrength: 0,
    tradeBlink: 0,
    lastTradeCount: -1,
    lastOpenCount: -1,
    rafId: null,
    pollTimer: null,
    strands: [],
    electrons: [],
    matrixSeed: []
  };

  function getAssetModelProfile(symbol) {
    const sym = String(symbol || 'XAU/USD').toUpperCase();
    if (sym.includes('XAU') || sym.includes('GOLD')) {
      return {
        name: 'SOLAR CRYSTAL TORUS',
        R: 1.05, rBase: 0.45, lobeU: 4, lobeV: 2, amp: 0.09, twistZ: 0, yScale: 1,
        coreType: 'octahedron',
        palette: ['#fbbf24', '#fef08a', '#f59e0b', '#fde68a', '#fffbeb', '#38bdf8'],
        accent: '#fbbf24',
        glowRgb: '251, 191, 36'
      };
    }
    if (sym.includes('BTC')) {
      return {
        name: 'TREFOIL PLASMA VORTEX',
        R: 1.02, rBase: 0.42, lobeU: 3, lobeV: 2, amp: 0.11, twistZ: 0.28, yScale: 1,
        coreType: 'cube',
        palette: ['#f97316', '#fb923c', '#fdba74', '#fbbf24', '#fff7ed', '#38bdf8'],
        accent: '#f97316',
        glowRgb: '249, 115, 22'
      };
    }
    if (sym.includes('ETH')) {
      return {
        name: 'ETHEREUM DIAMOND HELIX',
        R: 0.96, rBase: 0.44, lobeU: 6, lobeV: 3, amp: 0.10, twistZ: 0.14, yScale: 1.18,
        coreType: 'octahedron',
        palette: ['#a855f7', '#c084fc', '#818cf8', '#e9d5ff', '#38bdf8', '#f8fafc'],
        accent: '#a855f7',
        glowRgb: '168, 85, 247'
      };
    }
    if (sym.includes('SOL')) {
      return {
        name: 'PENTAGONAL HYPER-WAVE',
        R: 1.06, rBase: 0.43, lobeU: 5, lobeV: 3, amp: 0.135, twistZ: -0.18, yScale: 1,
        coreType: 'tetrahedron',
        palette: ['#2dd4bf', '#14b8a6', '#e879f9', '#a855f7', '#5eead4', '#f8fafc'],
        accent: '#2dd4bf',
        glowRgb: '45, 212, 191'
      };
    }
    if (sym.includes('BNB')) {
      return {
        name: 'HEXAGONAL SOVEREIGN RING',
        R: 1.08, rBase: 0.41, lobeU: 6, lobeV: 2, amp: 0.11, twistZ: 0, yScale: 1,
        coreType: 'icosahedron',
        palette: ['#eab308', '#facc15', '#10b981', '#fef08a', '#34d399', '#f8fafc'],
        accent: '#facc15',
        glowRgb: '250, 204, 21'
      };
    }
    if (sym.includes('XRP')) {
      return {
        name: 'RIPPLE SPHERICAL SHELL',
        R: 0.84, rBase: 0.56, lobeU: 8, lobeV: 2, amp: 0.095, twistZ: 0.1, yScale: 1,
        coreType: 'icosahedron',
        palette: ['#38bdf8', '#7dd3fc', '#bae6fd', '#e0f2fe', '#0284c7', '#f8fafc'],
        accent: '#38bdf8',
        glowRgb: '56, 189, 248'
      };
    }
    if (sym.includes('NIFTY') || sym.includes('SENSEX')) {
      return {
        name: 'CHAKRA 8-SPOKE REACTOR',
        R: 1.05, rBase: 0.44, lobeU: 8, lobeV: 2, amp: 0.115, twistZ: 0, yScale: 1,
        coreType: 'octahedron',
        palette: ['#fb923c', '#10b981', '#38bdf8', '#f8fafc', '#fbbf24', '#34d399'],
        accent: '#fb923c',
        glowRgb: '251, 146, 60'
      };
    }
    return {
      name: 'QUANTUM NEURAL TORUS',
      R: 1.05, rBase: 0.46, lobeU: 4, lobeV: 2, amp: 0.08, twistZ: 0, yScale: 1,
      coreType: 'icosahedron',
      palette: ['#e0f2fe', '#bae6fd', '#7dd3fc', '#38bdf8', '#c7d2fe', '#f8fafc'],
      accent: '#38bdf8',
      glowRgb: '56, 189, 248'
    };
  }

  function buildCoreGeometry(coreType) {
    if (coreType === 'cube') {
      const s = 0.34;
      return {
        verts: [
          { x: -s, y: -s, z: -s }, { x: s, y: -s, z: -s }, { x: s, y: s, z: -s }, { x: -s, y: s, z: -s },
          { x: -s, y: -s, z: s },  { x: s, y: -s, z: s },  { x: s, y: s, z: s },  { x: -s, y: s, z: s }
        ],
        edges: [
          [0,1],[1,2],[2,3],[3,0], [4,5],[5,6],[6,7],[7,4], [0,4],[1,5],[2,6],[3,7], [0,6],[1,7],[2,4],[3,5]
        ]
      };
    }
    if (coreType === 'octahedron') {
      const s = 0.50;
      return {
        verts: [
          { x: 0, y: s * 1.15, z: 0 }, { x: 0, y: -s * 1.15, z: 0 },
          { x: s, y: 0, z: 0 }, { x: -s, y: 0, z: 0 }, { x: 0, y: 0, z: s }, { x: 0, y: 0, z: -s }
        ],
        edges: [
          [0,2],[0,3],[0,4],[0,5], [1,2],[1,3],[1,4],[1,5], [2,4],[4,3],[3,5],[5,2]
        ]
      };
    }
    if (coreType === 'tetrahedron') {
      const s = 0.44;
      return {
        verts: [
          { x: 0, y: s * 1.1, z: 0 }, { x: s, y: -s * 0.7, z: s * 0.8 },
          { x: -s, y: -s * 0.7, z: s * 0.8 }, { x: 0, y: -s * 0.7, z: -s }
        ],
        edges: [[0,1],[0,2],[0,3],[1,2],[2,3],[3,1]]
      };
    }
    const phi = (1 + Math.sqrt(5)) / 2;
    const rawV = [
      [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
      [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
      [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]
    ];
    return {
      verts: rawV.map(([x, y, z]) => {
        const len = Math.hypot(x, y, z) || 1;
        return { x: (x / len) * 0.48, y: (y / len) * 0.48, z: (z / len) * 0.48 };
      }),
      edges: [
        [0, 11], [0, 5], [0, 1], [0, 7], [0, 10],
        [1, 5], [5, 11], [11, 10], [10, 7], [7, 1],
        [3, 9], [3, 4], [3, 2], [3, 6], [3, 8],
        [4, 9], [9, 8], [8, 6], [6, 2], [2, 4],
        [1, 9], [5, 4], [11, 2], [10, 6], [7, 8],
        [9, 5], [4, 11], [2, 10], [6, 7], [8, 1]
      ]
    };
  }

  function buildTorusTopology(symbol) {
    const prof = getAssetModelProfile(symbol);
    brainState.activeModelSymbol = String(symbol || 'XAU/USD');
    brainState.modelProfile = prof;
    brainState.strands = [];
    brainState.electrons = [];

    const N = 3600;
    for (let i = 0; i < N; i++) {
      const u = (i / N) * Math.PI * 2 * 37;
      const v = (i / N) * Math.PI * 2 * 13 + (i % 17) * 0.17;
      const harmonic = prof.amp * Math.sin(u * prof.lobeU + v * prof.lobeV);
      const r = prof.rBase + harmonic;
      const x = (prof.R + r * Math.cos(v)) * Math.cos(u);
      const y = (prof.R + r * Math.cos(v)) * Math.sin(u) * prof.yScale;
      const z = r * Math.sin(v) + prof.twistZ * Math.sin(u * 3);
      brainState.strands.push({
        x, y, z, u, v,
        color: prof.palette[i % prof.palette.length],
        isSpike: i % 29 === 0,
        isFilament: i % 2 === 0
      });
    }

    for (let e = 0; e < 18; e++) {
      brainState.electrons.push({
        u: (e / 18) * Math.PI * 2,
        v: (e * 1.37) % (Math.PI * 2),
        uSpeed: (e % 2 === 0 ? 1 : -1) * (1.45 + (e % 5) * 0.35),
        vSpeed: 2.8 + (e % 4) * 0.85,
        color: prof.palette[e % prof.palette.length],
        size: e < 8 ? 3.1 : 2.3,
        trailLen: 15
      });
    }

    const coreGeo = buildCoreGeometry(prof.coreType);
    brainState.icoVerts = coreGeo.verts;
    brainState.icoEdges = coreGeo.edges;

    if (brainState.matrixSeed.length === 0) {
      for (let r = 0; r < 8; r++) {
        const row = [];
        for (let c = 0; c < 18; c++) row.push(0);
        brainState.matrixSeed.push(row);
      }
    }
  }
  buildTorusTopology('XAU/USD');

  function torusPoint3D(u, v, phaseTime) {
    const prof = brainState.modelProfile || getAssetModelProfile('XAU/USD');
    const harmonic = prof.amp * Math.sin(u * prof.lobeU + v * prof.lobeV);
    const r = prof.rBase + harmonic;
    const wave = 1 + 0.035 * Math.sin(u * 2 - phaseTime * 2.2);
    return {
      x: (prof.R + r * Math.cos(v)) * Math.cos(u) * wave,
      y: (prof.R + r * Math.cos(v)) * Math.sin(u) * prof.yScale * wave,
      z: (r * Math.sin(v) + prof.twistZ * Math.sin(u * 3)) * wave
    };
  }

  function project3D(x, y, z, cosY, sinY, cosX, sinX, cx, cy, scale) {
    const x1 = x * cosY - z * sinY;
    const z1 = x * sinY + z * cosY;
    const y2 = y * cosX - z1 * sinX;
    const z2 = y * sinX + z1 * cosX;
    const depth = 3.3 / (3.3 - z2);
    return {
      sx: cx + x1 * scale * depth,
      sy: cy + y2 * scale * depth,
      z2,
      depth
    };
  }

  function drawDataStreamTether(ctx, x0, y0, cp1x, cp1y, cp2x, cp2y, x1, y1, color, phase, speed, packetCount, isHot, blinkWave, impactAtEnd) {
    const bezierPt = t => {
      const inv = 1 - t;
      return {
        x: inv * inv * inv * x0 + 3 * inv * inv * t * cp1x + 3 * inv * t * t * cp2x + t * t * t * x1,
        y: inv * inv * inv * y0 + 3 * inv * inv * t * cp1y + 3 * inv * t * t * cp2y + t * t * t * y1
      };
    };

    ctx.save();
    // 1. Base glowing conduit
    ctx.strokeStyle = color;
    ctx.globalAlpha = isHot ? 0.42 : 0.18 + blinkWave * 0.25;
    ctx.lineWidth = isHot ? 1.6 : 0.9;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x1, y1);
    ctx.stroke();

    // 2. Flowing directional energy current
    ctx.setLineDash([6, 14]);
    ctx.lineDashOffset = -phase * (32 * speed + blinkWave * 28);
    ctx.globalAlpha = isHot ? 0.72 : 0.34 + blinkWave * 0.35;
    ctx.lineWidth = isHot ? 1.8 : 1.1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x1, y1);
    ctx.stroke();
    ctx.setLineDash([]);

    // 3. Multi-packet comet stream with additive glow
    ctx.globalCompositeOperation = 'lighter';
    const spd = speed * (1 + blinkWave * 1.35);
    for (let p = 0; p < packetCount; p++) {
      const headT = (phase * spd + p / packetCount) % 1;
      // Comet tail
      for (let tr = 5; tr >= 1; tr--) {
        const tt = headT - tr * 0.018;
        if (tt < 0) continue;
        const tp = bezierPt(tt);
        ctx.globalAlpha = (1 - tr / 6) * (isHot ? 0.55 : 0.32);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, (isHot ? 2.4 : 1.7) * (1 - tr / 7), 0, Math.PI * 2);
        ctx.fill();
      }
      // Packet head + halo
      const hp = bezierPt(headT);
      const r = isHot || blinkWave > 0.25 ? 2.7 : 1.9;
      const halo = ctx.createRadialGradient(hp.x, hp.y, 0.3, hp.x, hp.y, r * 3.4);
      halo.addColorStop(0, '#ffffff');
      halo.addColorStop(0.35, color);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, r * 3.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 1;
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, r * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Entry / Exit node pulse ring
    const nx = impactAtEnd ? x1 : x0;
    const ny = impactAtEnd ? y1 : y0;
    const ringPhase = (phase * spd) % 1;
    ctx.globalAlpha = (1 - ringPhase) * (isHot ? 0.65 : 0.32);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(nx, ny, 2.5 + ringPhase * 7.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  function sizeCanvas(canvas, minH) {
    if (!canvas) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width || canvas.clientWidth || 320));
    const h = Math.max(minH || 80, Math.floor(rect.height || canvas.clientHeight || minH || 100));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function renderTorusFrame() {
    const viewEl = document.getElementById('view-brain');
    if (!viewEl || !viewEl.classList.contains('active')) {
      brainState.rafId = null;
      return;
    }

    const canvas = document.getElementById('brain-torus-canvas');
    const sized = sizeCanvas(canvas, 300);
    if (sized) {
      const { ctx, w, h } = sized;
      ctx.clearRect(0, 0, w, h);

      const intensityMult = brainState.intensity === 'reduced' ? 0.35 : brainState.intensity === 'high' ? 1.45 : 1.0;
      const d = brainState.data;
      const q = d?.quant || null;
      const atrVolBoost = q?.signals?.volatility?.atrPct ? Math.min(1.6, 0.85 + q.signals.volatility.atrPct * 0.45) : 1.0;
      const dt = brainState.paused ? 0 : 0.032 * intensityMult * atrVolBoost;
      brainState.phaseTime += dt;
      if (!brainState.paused) {
        brainState.sweepAngle = (brainState.sweepAngle + 0.028 * intensityMult) % (Math.PI * 2);
        if (!brainState.axisLocked && !brainState.dragging) {
          brainState.torusAngleY += (0.0055 + brainState.pulseStrength * 0.014) * intensityMult;
        }
      }
      brainState.pulseStrength *= 0.945;
      brainState.tradeBlink *= 0.965;
      brainState.hitTargets = [];

      // Strobe blink envelope when entering/closing a trade
      const blinkWave = brainState.tradeBlink > 0.03
        ? Math.max(0, Math.sin(brainState.phaseTime * 26)) * brainState.tradeBlink
        : 0;

      const spinEl = document.getElementById('brain-torus-spin');
      if (spinEl) {
        const deg = Math.round(((brainState.torusAngleY * 180) / Math.PI) % 360);
        const mName = (brainState.modelProfile?.name || 'NEURAL TORUS');
        spinEl.textContent = brainState.tradeBlink > 0.08
          ? `⚡ TRADE PULSE · ${mName}`
          : `${mName} · ${(deg + 360) % 360}°`;
      }

      const prof = brainState.modelProfile || getAssetModelProfile(d?.symbol || 'XAU/USD');
      if (d?.symbol && brainState.activeModelSymbol !== d.symbol) {
        buildTorusTopology(d.symbol);
      }
      const vp = d?.verdictPanel || {};
      const verdict = vp.verdict || 'RISKY';
      const coreAccent = prof.accent || (verdict === 'CLEAN' ? '#10b981' : verdict === 'OK' ? '#38bdf8' : verdict === 'RISKY' ? '#f59e0b' : '#ef4444');
      const coreGlow = `rgba(${prof.glowRgb || '56, 189, 248'}, 0.24)`;

      const cosY = Math.cos(brainState.torusAngleY);
      const sinY = Math.sin(brainState.torusAngleY);
      const cosX = Math.cos(brainState.torusAngleX);
      const sinX = Math.sin(brainState.torusAngleX);
      const wideLayout = w >= 720;
      const baseScale = wideLayout ? Math.min(w * 0.165, h * 0.285) : Math.min(w, h) * 0.29;
      const scale = baseScale * brainState.zoom;
      const cx = w * 0.49;
      const cy = h * 0.51;
      const pulseR = 1 + brainState.pulseStrength * 0.14 + blinkWave * 0.08 + Math.sin(brainState.phaseTime) * 0.012;

      // 1. Pure Black Neural Shell Canvas + Subtle Center Core Glow & 3D Cyber-Grid
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);
      const radGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, scale * 1.45);
      radGrad.addColorStop(0, blinkWave > 0.1 ? 'rgba(248, 250, 252, 0.45)' : `rgba(${prof.glowRgb || '224, 242, 254'}, 0.16)`);
      radGrad.addColorStop(0.55, `rgba(${prof.glowRgb || '56, 189, 248'}, ${0.05 + blinkWave * 0.12})`);
      radGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = radGrad;
      ctx.fillRect(0, 0, w, h);

      // 3D Perspective Cyber-Grid Floor (y = 1.25 in 3D space)
      ctx.save();
      const gridY = 1.22;
      const gridLim = 2.2;
      const gridStep = 0.44;
      ctx.lineWidth = 0.7;
      for (let g = -gridLim; g <= gridLim + 0.01; g += gridStep) {
        const pA = project3D(g, gridY, -gridLim, cosY, sinY, cosX, sinX, cx, cy, scale);
        const pB = project3D(g, gridY, gridLim, cosY, sinY, cosX, sinX, cx, cy, scale);
        const pC = project3D(-gridLim, gridY, g, cosY, sinY, cosX, sinX, cx, cy, scale);
        const pD = project3D(gridLim, gridY, g, cosY, sinY, cosX, sinX, cx, cy, scale);
        ctx.strokeStyle = blinkWave > 0.25 ? `rgba(${prof.glowRgb || '56, 189, 248'}, 0.28)` : `rgba(${prof.glowRgb || '56, 189, 248'}, 0.08)`;
        ctx.beginPath(); ctx.moveTo(pA.sx, pA.sy); ctx.lineTo(pB.sx, pB.sy); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(pC.sx, pC.sy); ctx.lineTo(pD.sx, pD.sy); ctx.stroke();
      }
      ctx.restore();

      // 1A. LEFT WING: 6 Expanded Quant Input Signals -> Neural Tethers into Torus
      const ks = d?.kalmanSeries || [];
      const wallet = d?.wallet || {};
      const qs = q?.signals || null;
      const sigInputs = qs ? [
        {
          tag: 'MOM', label: 'MOMENTUM',
          val: `${qs.momentum.score >= 0 ? '+' : ''}${qs.momentum.score}`,
          col: qs.momentum.score >= 0 ? '#38bdf8' : '#f43f5e',
          active: Math.abs(qs.momentum.score) >= 15,
          detail: `Score: ${qs.momentum.score} · Accel: ${qs.momentum.acceleration}% · ADX: ${qs.momentum.trendStrength} · Div: ${qs.momentum.divergence}`
        },
        {
          tag: 'FLOW', label: qs.orderFlow.liveVenuesCount ? `FLOW (${qs.orderFlow.liveVenuesCount}V)` : 'ORDER FLOW',
          val: `${qs.orderFlow.buySellImbalancePct >= 0 ? '+' : ''}${qs.orderFlow.buySellImbalancePct}%`,
          col: qs.orderFlow.aggressiveFlow === 'BUYING' ? '#10b981' : qs.orderFlow.aggressiveFlow === 'SELLING' ? '#f43f5e' : '#38bdf8',
          active: qs.orderFlow.aggressiveFlow !== 'BALANCED' || qs.orderFlow.volumeSpikeRatio >= 1.5 || (qs.orderFlow.absorptionBias && qs.orderFlow.absorptionBias !== 'NONE'),
          detail: `Src: ${qs.orderFlow.source || 'OHLCV'} · Book: ${qs.orderFlow.bookImbalancePct ?? 0}% · Imbal: ${qs.orderFlow.buySellImbalancePct}% (${qs.orderFlow.aggressiveFlow}) · Abs: ${qs.orderFlow.absorptionBias || 'NONE'} · Ice: ${qs.orderFlow.icebergBias || 'NONE'} · ${qs.orderFlow.microstructureSignal || ''}`
        },
        {
          tag: 'VWAP', label: 'VWAP INTEL',
          val: `${qs.vwap.deviationPct >= 0 ? '+' : ''}${qs.vwap.deviationPct}%`,
          col: qs.vwap.pricePosition === 'ABOVE' ? '#10b981' : qs.vwap.pricePosition === 'BELOW' ? '#f43f5e' : '#60a5fa',
          active: qs.vwap.event !== 'NEUTRAL' || Math.abs(qs.vwap.deviationPct) > 0.2,
          detail: `VWAP: ${qs.vwap.currentVwap} · Pos: ${qs.vwap.pricePosition} · Event: ${qs.vwap.event} · Bands: [${qs.vwap.lowerBand}, ${qs.vwap.upperBand}]`
        },
        {
          tag: 'VOL', label: 'VOLATILITY',
          val: `${qs.volatility.atrPct}% · ${qs.volatility.state.slice(0, 4)}`,
          col: qs.volatility.state === 'EXPANSION' ? '#f43f5e' : qs.volatility.state === 'COMPRESSION' ? '#fbbf24' : '#a855f7',
          active: qs.volatility.state !== 'NORMAL',
          detail: `ATR: ${qs.volatility.atr} (${qs.volatility.atrPct}%) · HV: ${qs.volatility.historicalVolPct}% · State: ${qs.volatility.state} · Regime: ${qs.volatility.regime}`
        },
        {
          tag: 'RSI', label: 'RSI INTEL',
          val: `${qs.rsi.current} · ${qs.rsi.condition.slice(0, 4)}`,
          col: qs.rsi.condition === 'OVERBOUGHT' ? '#f43f5e' : qs.rsi.condition === 'OVERSOLD' ? '#10b981' : '#fbbf24',
          active: qs.rsi.condition !== 'NEUTRAL' || qs.rsi.divergence !== 'NONE',
          detail: `RSI(14): ${qs.rsi.current} (${qs.rsi.condition}) · Div: ${qs.rsi.divergence} · Shift: ${qs.rsi.momentumShift}`
        },
        {
          tag: 'RISK', label: 'RISK INTEL',
          val: `${qs.risk.exposurePct}% · ${qs.risk.riskRewardRatio}:1`,
          col: qs.risk.volAdjustedRiskScore >= 75 ? '#f43f5e' : '#38bdf8',
          active: qs.risk.volAdjustedRiskScore >= 70,
          detail: `Exposure: ${qs.risk.exposurePct}% · SL Dist: ${qs.risk.stopLossDistancePct}% · R:R ${qs.risk.riskRewardRatio}:1 · Size: ${qs.risk.suggestedSizePct}% · MaxDD: ${qs.risk.maxDrawdownPct}%`
        }
      ] : [
        { tag: 'MOM', label: 'MOMENTUM', val: '0.0%', col: '#38bdf8', active: false, detail: 'Awaiting live data...' },
        { tag: 'FLOW', label: 'ORDER FLOW', val: '0%', col: '#10b981', active: false, detail: 'Awaiting live data...' },
        { tag: 'VWAP', label: 'VWAP INTEL', val: '0.00%', col: '#60a5fa', active: false, detail: 'Awaiting live data...' },
        { tag: 'VOL', label: 'VOLATILITY', val: '0.00%', col: '#a855f7', active: false, detail: 'Awaiting live data...' },
        { tag: 'RSI', label: 'RSI INTEL', val: '50.0', col: '#fbbf24', active: false, detail: 'Awaiting live data...' },
        { tag: 'RISK', label: 'RISK INTEL', val: `${Number(wallet.portfolioHeatPercent ?? 0).toFixed(1)}%`, col: '#f43f5e', active: false, detail: 'Awaiting live data...' }
      ];

      if (wideLayout) {
        const leftX = 12;
        const leftW = Math.min(212, w * 0.21);
        const startY = 38;
        const rowH = Math.min(54, (h - 95) / sigInputs.length);

        ctx.save();
        ctx.fillStyle = '#64748b';
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText('INPUT SIGNALS · LIVE QUANT TELEMETRY', leftX, startY - 10);

        sigInputs.forEach((inp, idx) => {
          const ry = startY + idx * rowH;
          const midRowY = ry + rowH * 0.46;

          brainState.hitTargets.push({
            x: leftX, y: ry, w: leftW, h: rowH - 6,
            title: `${inp.label} (${inp.tag})`,
            body: inp.detail,
            inspect: `${inp.label}: ${inp.detail}`
          });

          // Mini card & sparkline
          ctx.fillStyle = 'rgba(7, 12, 24, 0.80)';
          ctx.strokeStyle = inp.active || blinkWave > 0.25 ? inp.col : 'rgba(148, 163, 184, 0.16)';
          ctx.lineWidth = 1;
          ctx.fillRect(leftX, ry, leftW - 36, rowH - 6);
          ctx.strokeRect(leftX, ry, leftW - 36, rowH - 6);

          ctx.fillStyle = '#94a3b8';
          ctx.font = '700 8px "JetBrains Mono", monospace';
          ctx.fillText(inp.label, leftX + 6, ry + 11);

          ctx.fillStyle = '#f8fafc';
          ctx.font = '700 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(inp.val, leftX + leftW - 42, ry + 11);
          ctx.textAlign = 'left';

          // Live animated sparkline inside row
          const spX = leftX + 6;
          const spW = leftW - 50;
          const spY = ry + rowH - 13;
          ctx.strokeStyle = inp.col;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          for (let s = 0; s < 18; s++) {
            const sx = spX + (s / 17) * spW;
            const kVal = ks[ks.length - 18 + s];
            const baseWave = Math.sin(brainState.phaseTime * 2.2 + s * 0.55 + idx * 1.1) * 4.5;
            const dy = kVal ? ((kVal.zScore || 0) * 2.2 + baseWave * 0.4) : baseWave;
            const sy = spY - Math.max(-7, Math.min(7, dy));
            if (s === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          ctx.stroke();

          // Glowing Tag Pill
          const pillX = leftX + leftW - 32;
          const pillY = midRowY - 8;
          ctx.fillStyle = inp.active ? inp.col : 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = inp.col;
          ctx.lineWidth = 1.2;
          ctx.fillRect(pillX, pillY, 32, 16);
          ctx.strokeRect(pillX, pillY, 32, 16);
          ctx.fillStyle = inp.active ? '#020617' : inp.col;
          ctx.font = '800 8px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(inp.tag, pillX + 16, pillY + 11);
          ctx.textAlign = 'left';

          // Curved Bezier Neural Tether into Left Rim of Torus (IN-DATA)
          if (brainState.layers.tethers) {
            const tx0 = pillX + 32;
            const ty0 = midRowY;
            const tx1 = cx - scale * (0.95 + (idx % 2) * 0.14);
            const ty1 = cy + (idx - 2.5) * (scale * 0.34);
            const cp1x = tx0 + (tx1 - tx0) * 0.45;
            const cp2x = tx0 + (tx1 - tx0) * 0.65;

            drawDataStreamTether(
              ctx, tx0, ty0, cp1x, ty0, cp2x, ty1, tx1, ty1,
              inp.col, brainState.phaseTime + idx * 0.37, 0.55 + idx * 0.06,
              inp.active ? 3 : 2, inp.active, blinkWave, true
            );
          }
        });
        ctx.restore();
      }

      // 1A-RIGHT WING: Score Histogram + 6 Specialized Agent Decisions
      const agents6 = q?.agents6 || [];
      const votes = d?.council?.votes || [];
      if (wideLayout) {
        const rightW = Math.min(238, w * 0.225);
        const rightX = w - rightW - 12;
        const histY = 36;
        const histH = 54;
        const scoreSys = q?.scoreSystem || {};

        ctx.save();
        ctx.fillStyle = '#64748b';
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        const finalDec = scoreSys.finalDecision || vp.action || 'WAIT';
        ctx.fillText(`DECISION LADDER · ${finalDec}`, rightX, histY - 8);

        // Mini Score Distribution Histogram
        ctx.fillStyle = 'rgba(7, 12, 24, 0.80)';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
        ctx.fillRect(rightX, histY, rightW, histH);
        ctx.strokeRect(rightX, histY, rightW, histH);

        const histCols = 14;
        const hbW = (rightW - 16) / histCols;
        const centerScore = scoreSys.overallMarketConfidence ?? vp.score ?? 50;
        for (let b = 0; b < histCols; b++) {
          const scoreBin = (b / (histCols - 1)) * 100;
          const dist = Math.exp(-Math.pow((scoreBin - centerScore) / 22, 2));
          const anim = 0.85 + 0.15 * Math.sin(brainState.phaseTime * 2.5 + b * 0.6);
          const bh = Math.max(4, dist * (histH - 14) * anim);
          ctx.fillStyle = scoreBin >= 65 ? '#10b981' : scoreBin >= 45 ? '#fbbf24' : '#f43f5e';
          ctx.globalAlpha = 0.78;
          ctx.fillRect(rightX + 8 + b * hbW, histY + histH - 5 - bh, Math.max(2, hbW - 2), bh);
        }
        ctx.globalAlpha = 1;

        // 6 Specialized Agent Decision Cards tethered to Right Rim of Torus
        const cardList = agents6.length > 0 ? agents6 : votes.map(v => ({
          name: v.agent,
          bias: v.vote === 'BUY' ? 'BULLISH' : v.vote === 'SELL' ? 'BEARISH' : 'NEUTRAL',
          confidence: v.confidence,
          decision: v.veto ? 'VETO' : v.vote === 'HOLD' ? 'WAIT' : v.vote,
          reason: v.reason,
          evidence: [],
          conditions: [],
          opportunities: [],
          risks: []
        }));
        const cardStartY = histY + histH + 8;
        const cardCount = Math.max(6, cardList.length);
        const cardRowH = Math.min(48, (h - cardStartY - 10) / cardCount);

        for (let k = 0; k < cardCount; k++) {
          const ag = cardList[k] || { name: `Agent ${k + 1}`, bias: 'INSUFFICIENT_DATA', confidence: null, decision: 'INSUFFICIENT_DATA', reason: 'INSUFFICIENT DATA' };
          const cyCard = cardStartY + k * cardRowH;
          const midCardY = cyCard + (cardRowH - 5) * 0.5;
          const isBuy = ag.decision === 'BUY' || ag.bias === 'BULLISH';
          const isSell = ag.decision === 'SELL' || ag.decision === 'VETO' || ag.bias === 'BEARISH';
          const isInsuff = ag.decision === 'INSUFFICIENT_DATA';
          const cCol = isInsuff ? '#64748b' : ag.decision === 'VETO' ? '#ef4444' : isBuy ? '#10b981' : isSell ? '#f43f5e' : '#fbbf24';
          const statusTxt = isInsuff ? 'NO DATA' : ag.decision;

          brainState.hitTargets.push({
            x: rightX, y: cyCard, w: rightW, h: cardRowH - 5,
            title: `${ag.name} · ${statusTxt} (${ag.confidence ?? 'N/A'}%)`,
            body: `${ag.reason}${ag.evidence?.length ? ' | ' + ag.evidence.join(' · ') : ''}`,
            inspect: `${ag.name} [${ag.state || ag.bias}] — Decision: ${statusTxt} (${ag.confidence ?? 'N/A'}%). Evidence: ${(ag.evidence || []).join('; ') || 'N/A'}. Risks: ${(ag.risks || []).join('; ') || 'None'}`
          });

          // Curved Bezier Output Tether from Torus Right Rim to Card (OUT-DATA)
          if (brainState.layers.tethers) {
            const ox0 = cx + scale * (0.95 + (k % 2) * 0.14);
            const oy0 = cy + (k - 2.5) * (scale * 0.28);
            const ox1 = rightX;
            const oy1 = midCardY;
            const cp1x = ox0 + (ox1 - ox0) * 0.38;
            const cp2x = ox0 + (ox1 - ox0) * 0.65;

            drawDataStreamTether(
              ctx, ox0, oy0, cp1x, oy0, cp2x, oy1, ox1, oy1,
              cCol, brainState.phaseTime + k * 0.41, 0.68 + k * 0.05,
              isBuy || isSell ? 3 : 2, isBuy || isSell, blinkWave, false
            );
          }

          // Decision Card Box
          ctx.fillStyle = 'rgba(7, 12, 24, 0.84)';
          ctx.strokeStyle = isBuy || isSell || blinkWave > 0.3 ? cCol : 'rgba(148, 163, 184, 0.18)';
          ctx.lineWidth = 1;
          ctx.fillRect(rightX, cyCard, rightW, cardRowH - 5);
          ctx.strokeRect(rightX, cyCard, rightW, cardRowH - 5);

          // Score Badge on Left of Card
          ctx.fillStyle = cCol;
          ctx.fillRect(rightX + 4, cyCard + 4, 28, cardRowH - 13);
          ctx.fillStyle = '#020617';
          ctx.font = '800 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(ag.confidence === null || ag.confidence === undefined ? '--' : String(Math.round(ag.confidence)), rightX + 18, midCardY + 3);

          // Agent Name + Status + Plain-English Reason
          ctx.textAlign = 'left';
          ctx.fillStyle = cCol;
          ctx.font = '800 8px "JetBrains Mono", monospace';
          ctx.fillText(`${statusTxt} · ${String(ag.name || '').replace(' Agent', '').toUpperCase()}`, rightX + 38, cyCard + 12);

          ctx.fillStyle = '#cbd5e1';
          ctx.font = '500 8px "JetBrains Mono", monospace';
          ctx.fillText(String(ag.reason || '').slice(0, 34), rightX + 38, cyCard + 23);
        }
        ctx.restore();
      }

      // 1A-ZONES: Liquidity, S&R, and FVG Zones Layer behind Torus
      if (brainState.layers.zones && q?.structure) {
        const st = q.structure;
        ctx.save();
        ctx.font = '700 8px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        if (st.buySideLiquidity > 0) {
          ctx.strokeStyle = 'rgba(244, 63, 94, 0.32)';
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(cx - scale * 1.35, cy - scale * 1.15);
          ctx.lineTo(cx + scale * 1.35, cy - scale * 1.15);
          ctx.stroke();
          ctx.fillStyle = 'rgba(244, 63, 94, 0.75)';
          ctx.fillText(`BSL LIQUIDITY ${st.buySideLiquidity}`, cx, cy - scale * 1.19);
        }
        if (st.sellSideLiquidity > 0) {
          ctx.strokeStyle = 'rgba(16, 185, 129, 0.32)';
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(cx - scale * 1.35, cy + scale * 1.15);
          ctx.lineTo(cx + scale * 1.35, cy + scale * 1.15);
          ctx.stroke();
          ctx.fillStyle = 'rgba(16, 185, 129, 0.75)';
          ctx.fillText(`SSL LIQUIDITY ${st.sellSideLiquidity}`, cx, cy + scale * 1.24);
        }
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 1B. 3D Geodesic Icosahedron Core inside the Reactor
      if (brainState.icoVerts && brainState.icoEdges) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const icoSpin = brainState.phaseTime * 0.9;
        const cI = Math.cos(icoSpin), sI = Math.sin(icoSpin);
        const icoScale = 1 + Math.sin(brainState.phaseTime * 3.2) * 0.08 + blinkWave * 0.25;
        const projV = brainState.icoVerts.map(v => {
          const rx = v.x * cI - v.z * sI;
          const rz = v.x * sI + v.z * cI;
          return project3D(rx * icoScale, v.y * icoScale, rz * icoScale, cosY, sinY, cosX, sinX, cx, cy, scale);
        });
        ctx.strokeStyle = blinkWave > 0.35 ? '#f8fafc' : coreAccent;
        ctx.lineWidth = 1.15 + blinkWave * 1.1;
        ctx.globalAlpha = 0.34 + blinkWave * 0.45;
        ctx.beginPath();
        for (let i = 0; i < brainState.icoEdges.length; i++) {
          const [a, b] = brainState.icoEdges[i];
          ctx.moveTo(projV[a].sx, projV[a].sy);
          ctx.lineTo(projV[b].sx, projV[b].sy);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 1C. 3D Holographic Orbital Spectrum Ring (Equalizer Bars in 3D Space)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const specBars = 48;
      const specR = 1.72;
      for (let b = 0; b < specBars; b++) {
        const ang = (b / specBars) * Math.PI * 2 + brainState.phaseTime * 0.25;
        const amp = 0.06 + 0.14 * Math.abs(Math.sin(brainState.phaseTime * 3.4 + b * 0.55)) + blinkWave * 0.16;
        const p0 = project3D(Math.cos(ang) * specR, 0, Math.sin(ang) * specR, cosY, sinY, cosX, sinX, cx, cy, scale);
        const p1 = project3D(Math.cos(ang) * (specR + amp), -amp * 0.5, Math.sin(ang) * (specR + amp), cosY, sinY, cosX, sinX, cx, cy, scale);
        ctx.strokeStyle = b % 3 === 0 ? '#7dd3fc' : b % 2 === 0 ? '#38bdf8' : '#a855f7';
        ctx.globalAlpha = Math.max(0.12, Math.min(0.55, (p0.z2 + 1.8) / 3.4));
        ctx.lineWidth = 1.5 * p0.depth;
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
      }
      ctx.restore();

      // 2. Volumetric Radar Sweep Cone
      const sweepX = cx + Math.cos(brainState.sweepAngle) * scale * 1.9;
      const sweepY = cy + Math.sin(brainState.sweepAngle) * scale * 0.72;
      const sweepGrad = ctx.createLinearGradient(cx, cy, sweepX, sweepY);
      sweepGrad.addColorStop(0, `rgba(56, 189, 248, ${(0.25 + blinkWave * 0.35).toFixed(2)})`);
      sweepGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
      ctx.fillStyle = sweepGrad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.ellipse(cx, cy, scale * 1.88, scale * 0.72, 0, brainState.sweepAngle - 0.32, brainState.sweepAngle);
      ctx.closePath();
      ctx.fill();

      // 3. Project 3,600 Toroidal Synapses with Market-Pressure Wave Modulation
      if (brainState.layers.particles) {
        const projected = [];
        const stepP = brainState.intensity === 'reduced' ? 2 : 1;
        const pressureDir = (q?.scoreSystem?.bullishProbability ?? 50) >= (q?.scoreSystem?.bearishProbability ?? 50) ? 1 : -1;
        for (let i = 0; i < brainState.strands.length; i += stepP) {
          const pt = brainState.strands[i];
          const wave = 1 + 0.035 * Math.sin(pt.u * 2 - brainState.phaseTime * 2.2 * pressureDir);
          const x0 = pt.x * wave;
          const y0 = pt.y * wave;
          const z0 = pt.z * wave;

          const x1 = x0 * cosY - z0 * sinY;
          const z1 = x0 * sinY + z0 * cosY;
          const y2 = y0 * cosX - z1 * sinX;
          const z2 = y0 * sinX + z1 * cosX;

          const depth = 3.3 / (3.3 - z2);
          const sx = cx + x1 * scale * depth * pulseR;
          const sy = cy + y2 * scale * depth * pulseR;
          const angleToBeam = Math.abs(Math.atan2(Math.sin(Math.atan2(sy - cy, sx - cx) - brainState.sweepAngle), Math.cos(Math.atan2(sy - cy, sx - cx) - brainState.sweepAngle)));
          const beamLit = angleToBeam < 0.35 || blinkWave > 0.35;
          projected.push({ sx, sy, z2, depth, pt, beamLit });
        }

        projected.sort((a, b) => a.z2 - b.z2);

        for (let i = 0; i < projected.length; i++) {
          const p = projected[i];
          const alpha = Math.max(0.12, Math.min(0.95, (p.z2 + 1.55) / 2.75));
          const col = p.beamLit ? '#f8fafc' : p.pt.color;
          ctx.fillStyle = col;
          ctx.globalAlpha = p.beamLit ? Math.min(1, alpha + 0.35) : alpha * 0.78;
          const size = p.depth * (p.beamLit ? 2.1 : p.pt.isSpike ? 2.25 : 1.15);
          ctx.fillRect(p.sx, p.sy, size, size);

          if (p.pt.isFilament && i > 0 && Math.abs(p.sx - projected[i - 1].sx) < 24 && Math.abs(p.sy - projected[i - 1].sy) < 24) {
            ctx.strokeStyle = p.beamLit ? coreAccent : p.pt.color;
            ctx.globalAlpha = alpha * (p.beamLit ? 0.36 : 0.16);
            ctx.lineWidth = p.beamLit ? 1.1 : 0.7;
            ctx.beginPath();
            ctx.moveTo(projected[i - 1].sx, projected[i - 1].sy);
            ctx.lineTo(p.sx, p.sy);
            ctx.stroke();
          }

          if (p.pt.isSpike && p.z2 > -0.1) {
            const dx = p.sx - cx;
            const dy = p.sy - cy;
            const len = Math.hypot(dx, dy) || 1;
            const spikeLen = (p.beamLit ? 20 : 12) + brainState.pulseStrength * 24;
            ctx.strokeStyle = coreAccent;
            ctx.globalAlpha = alpha * 0.62;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(p.sx, p.sy);
            ctx.lineTo(p.sx + (dx / len) * spikeLen, p.sy + (dy / len) * spikeLen);
            ctx.stroke();
          }
        }
      }

      // 3B. Electron Moments Flowing Inside the Toroidal Neural Shell
      if (brainState.layers.electrons) {
        ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const speedMult = 1 + brainState.pulseStrength * 2.2 + blinkWave * 1.8;
      const arcTargets = [];
      for (let e = 0; e < brainState.electrons.length; e++) {
        const el = brainState.electrons[e];
        el.u += el.uSpeed * dt * speedMult;
        el.v += el.vSpeed * dt * speedMult;

        // Glowing plasma comet trail along the torus surface
        for (let t = el.trailLen; t >= 1; t--) {
          const tu = el.u - el.uSpeed * dt * 0.55 * t;
          const tv = el.v - el.vSpeed * dt * 0.55 * t;
          const pt3 = torusPoint3D(tu, tv, brainState.phaseTime);
          const x1 = pt3.x * cosY - pt3.z * sinY;
          const z1 = pt3.x * sinY + pt3.z * cosY;
          const y2 = pt3.y * cosX - z1 * sinX;
          const z2 = pt3.y * sinX + z1 * cosX;
          const depth = 3.3 / (3.3 - z2);
          const sx = cx + x1 * scale * depth * pulseR;
          const sy = cy + y2 * scale * depth * pulseR;
          const frac = 1 - t / (el.trailLen + 1);
          ctx.globalAlpha = frac * frac * (0.55 + blinkWave * 0.35);
          ctx.fillStyle = el.color;
          ctx.beginPath();
          ctx.arc(sx, sy, el.size * depth * frac * 0.85, 0, Math.PI * 2);
          ctx.fill();
        }

        // Electron head
        const head3 = torusPoint3D(el.u, el.v, brainState.phaseTime);
        const hx1 = head3.x * cosY - head3.z * sinY;
        const hz1 = head3.x * sinY + head3.z * cosY;
        const hy2 = head3.y * cosX - hz1 * sinX;
        const hz2 = head3.y * sinX + hz1 * cosX;
        const hDepth = 3.3 / (3.3 - hz2);
        const hsx = cx + hx1 * scale * hDepth * pulseR;
        const hsy = cy + hy2 * scale * hDepth * pulseR;
        const eR = el.size * hDepth * (1 + blinkWave * 0.45);

        const eGlow = ctx.createRadialGradient(hsx, hsy, 0.4, hsx, hsy, eR * 3.8);
        eGlow.addColorStop(0, '#ffffff');
        eGlow.addColorStop(0.3, el.color);
        eGlow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = eGlow;
        ctx.beginPath();
        ctx.arc(hsx, hsy, eR * 3.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = 1;
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.arc(hsx, hsy, Math.max(1.3, eR * 0.65), 0, Math.PI * 2);
        ctx.fill();

        if (hz2 > 0 && (e % 3 === 0 || blinkWave > 0.25)) {
          arcTargets.push({ sx: hsx, sy: hsy, color: el.color });
        }
      }

      // Electric synaptic arcs on electron surges & trade entry blink
      const maxArcs = blinkWave > 0.2 ? Math.min(arcTargets.length, 6) : 2;
      for (let a = 0; a < maxArcs; a++) {
        const tgt = arcTargets[a];
        if (!tgt) continue;
        if (blinkWave < 0.15 && Math.sin(brainState.phaseTime * 20 + a * 2.7) < 0.2) continue;
        ctx.globalAlpha = 0.28 + blinkWave * 0.55;
        ctx.strokeStyle = blinkWave > 0.35 ? '#f8fafc' : tgt.color;
        ctx.lineWidth = blinkWave > 0.35 ? 1.4 : 0.95;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        for (let st = 1; st < 4; st++) {
          const f = st / 4;
          const jx = Math.sin(brainState.phaseTime * 34 + st * 7 + a) * 8;
          const jy = Math.cos(brainState.phaseTime * 31 + st * 5 + a) * 8;
          ctx.lineTo(cx + (tgt.sx - cx) * f + jx, cy + (tgt.sy - cy) * f + jy);
        }
        ctx.lineTo(tgt.sx, tgt.sy);
        ctx.stroke();
      }
      ctx.restore();
      }

      // 3C. Event-Driven Expanding Market Shockwaves (Liquidity Sweep / BOS / CHoCH / Veto)
      if (brainState.eventShockwaves.length > 0) {
        ctx.save();
        for (let sw = brainState.eventShockwaves.length - 1; sw >= 0; sw--) {
          const ev = brainState.eventShockwaves[sw];
          if (!brainState.paused) ev.progress += 0.014;
          if (ev.progress >= 1) {
            brainState.eventShockwaves.splice(sw, 1);
            continue;
          }
          const r = 24 + ev.progress * scale * 1.85;
          ctx.globalAlpha = (1 - ev.progress) * 0.82;
          ctx.strokeStyle = ev.color;
          ctx.lineWidth = 2.2 * (1 - ev.progress) + 0.5;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          if (ev.progress < 0.72) {
            ctx.fillStyle = ev.color;
            ctx.font = '800 9px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`⚡ ${ev.label}`, cx, cy - r - 6);
          }
        }
        ctx.restore();
      }

      // 4. Dual Counter-Rotating Gyroscopic Scanner Rings
      ctx.globalAlpha = 0.65 + blinkWave * 0.35;
      ctx.strokeStyle = blinkWave > 0.35 ? '#f8fafc' : coreAccent;
      ctx.lineWidth = 1.25 + blinkWave * 1.1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, scale * 1.58 * pulseR, scale * 0.54 * pulseR, Math.sin(brainState.phaseTime * 0.5) * 0.25, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(168, 85, 247, 0.55)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.ellipse(cx, cy, scale * 1.48 * pulseR, scale * 0.48 * pulseR, -Math.cos(brainState.phaseTime * 0.4) * 0.35 + 0.5, 0, Math.PI * 2);
      ctx.stroke();

      // 5. Orbiting 5-Agent Satellite Nodes tethered to Reactor Core
      const satCount = votes.length || 5;
      for (let k = 0; k < satCount; k++) {
        const v = votes[k] || { agent: `AGENT ${k + 1}`, vote: 'HOLD', confidence: 50 };
        const a = brainState.phaseTime * 0.45 + (k / satCount) * Math.PI * 2;
        const ox = cx + Math.cos(a) * scale * 1.72;
        const oy = cy + Math.sin(a) * scale * 0.62;
        const sCol = v.veto ? '#ef4444' : v.vote === 'BUY' ? '#10b981' : v.vote === 'SELL' ? '#f43f5e' : '#38bdf8';

        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = sCol;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(ox, oy);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.globalAlpha = 0.95;
        ctx.fillStyle = '#050811';
        ctx.beginPath();
        ctx.arc(ox, oy, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = sCol;
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.fillStyle = sCol;
        ctx.font = '700 8px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(v.agent || '').split(' ')[0].toUpperCase(), ox, oy - 9);
      }

      // 6. Central Core Energy Ring + Score Readout (Blinks on Trade Entry)
      if (blinkWave > 0.05) {
        ctx.globalAlpha = blinkWave * 0.75;
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy, 22 + (1 - blinkWave) * 34, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = blinkWave > 0.45 ? 'rgba(56, 189, 248, 0.35)' : 'rgba(5, 8, 17, 0.85)';
      ctx.beginPath();
      ctx.arc(cx, cy, 22 + blinkWave * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = blinkWave > 0.45 ? '#f8fafc' : coreAccent;
      ctx.lineWidth = 2 + blinkWave * 1.5;
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 12px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(String(Math.round(vp.score ?? 50)), cx, cy + 4);

      // 7. Holographic Live Mini-Graphs inside the Neural Shell (Bottom-Right)
      const gw = Math.min(118, w * 0.30);
      const gh = 36;
      const gx = w - gw - 10;
      const gy = h - gh - 10;
      ctx.save();
      ctx.fillStyle = 'rgba(4, 8, 18, 0.72)';
      ctx.strokeStyle = blinkWave > 0.25 ? 'rgba(248, 250, 252, 0.65)' : 'rgba(56, 189, 248, 0.28)';
      ctx.lineWidth = 1;
      ctx.fillRect(gx, gy, gw, gh);
      ctx.strokeRect(gx, gy, gw, gh);

      // Animated spectrum bars (left half of mini-HUD)
      const bars = 12;
      const bw = (gw * 0.44) / bars;
      for (let b = 0; b < bars; b++) {
        const amp = 0.25 + 0.75 * Math.abs(Math.sin(brainState.phaseTime * (2.6 + b * 0.22) + b * 0.7));
        const bh = amp * (gh - 10) * (1 + blinkWave * 0.25);
        ctx.fillStyle = b % 3 === 0 ? '#a855f7' : b % 2 === 0 ? '#10b981' : '#38bdf8';
        ctx.globalAlpha = 0.75;
        ctx.fillRect(gx + 5 + b * bw, gy + gh - 4 - Math.min(gh - 8, bh), Math.max(1.5, bw - 1.2), Math.min(gh - 8, bh));
      }

      // Animated live Kalman/oscillator micro-line (right half of mini-HUD)
      const lx0 = gx + gw * 0.52;
      const lw = gw * 0.44;
      ctx.globalAlpha = 0.92;
      ctx.strokeStyle = coreAccent;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      if (ks && ks.length > 4) {
        const slice = ks.slice(-18);
        const vals = slice.map(k => k.filtered ?? k.price ?? 0);
        const minV = Math.min(...vals);
        const maxV = Math.max(...vals);
        const rng = Math.max(1e-6, maxV - minV);
        slice.forEach((k, idx) => {
          const px = lx0 + (idx / (slice.length - 1)) * lw;
          const wave = Math.sin(brainState.phaseTime * 4 + idx * 0.6) * 1.4;
          const py = gy + gh - 6 - (((vals[idx] - minV) / rng) * (gh - 14)) + wave;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
      } else {
        for (let idx = 0; idx < 16; idx++) {
          const px = lx0 + (idx / 15) * lw;
          const py = gy + gh * 0.5 + Math.sin(brainState.phaseTime * 3.5 + idx * 0.55) * (gh * 0.28);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();

      ctx.globalAlpha = 1;

      // Sync-animate the adjacent Row 4 charts (Kalman, Edge Oscillator, Bowtie)
      if (d) {
        renderKalman(d.kalmanSeries);
        renderEdgeOscillator(d.kalmanSeries);
        renderBowtie(d.recentTrades);
      }
    }

    brainState.rafId = requestAnimationFrame(renderTorusFrame);
  }

  function renderBowtie(trades) {
    const sized = sizeCanvas(document.getElementById('brain-bowtie-canvas'), 74);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);

    const midY = h * 0.52;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const list = (trades || []).slice(0, 28).reverse();
    const maxAbs = Math.max(10, ...list.map(t => Math.abs(t.pnl || 0)));

    if (list.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '10px JetBrains Mono';
      ctx.fillText('Awaiting trade payoffs...', 8, midY - 6);
      return;
    }

    const stepX = w / Math.max(1, list.length - 1);
    // Win wing (top green) & Loss wing (bottom red)
    ctx.beginPath();
    ctx.moveTo(0, midY);
    list.forEach((t, i) => {
      const y = t.pnl >= 0 ? midY - (t.pnl / maxAbs) * (h * 0.42) : midY;
      ctx.lineTo(i * stepX, y);
    });
    ctx.lineTo(w, midY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, midY);
    list.forEach((t, i) => {
      const y = t.pnl < 0 ? midY + (Math.abs(t.pnl) / maxAbs) * (h * 0.42) : midY;
      ctx.lineTo(i * stepX, y);
    });
    ctx.lineTo(w, midY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(244, 63, 94, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#f43f5e';
    ctx.stroke();

    // Animated scanning telemetry line on Bowtie
    const scanX = ((brainState.phaseTime * 0.16) % 1) * w;
    const scanGrad = ctx.createLinearGradient(scanX - 18, 0, scanX + 4, 0);
    scanGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
    scanGrad.addColorStop(0.85, 'rgba(56, 189, 248, 0.25)');
    scanGrad.addColorStop(1, 'rgba(248, 250, 252, 0.55)');
    ctx.fillStyle = scanGrad;
    ctx.fillRect(Math.max(0, scanX - 18), 0, 22, h);
  }

  function renderEdgeOscillator(kalmanSeries) {
    const sized = sizeCanvas(document.getElementById('brain-edge-canvas'), 112);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);

    if (!kalmanSeries || kalmanSeries.length < 3) return;
    const edges = kalmanSeries.map(k => (k.price > 0 ? ((k.filtered - k.price) / k.price) * 1000 : 0));
    const maxE = Math.max(0.5, ...edges.map(Math.abs));
    const midY = h * 0.56;
    const stepX = w / (edges.length - 1);

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();
    ctx.setLineDash([]);

    for (let i = 1; i < edges.length; i++) {
      const x0 = (i - 1) * stepX;
      const x1 = i * stepX;
      const y0 = midY - (edges[i - 1] / maxE) * (h * 0.4);
      const y1 = midY - (edges[i] / maxE) * (h * 0.4);
      const pos = edges[i] >= 0;
      ctx.fillStyle = pos ? 'rgba(16, 185, 129, 0.24)' : 'rgba(244, 63, 94, 0.24)';
      ctx.beginPath();
      ctx.moveTo(x0, midY);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, midY);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = pos ? '#10b981' : '#f43f5e';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Spot normalized overlay in amber
    const prices = kalmanSeries.map(k => k.price);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const rng = Math.max(1e-6, maxP - minP);
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    let lastPx = 0, lastPy = midY;
    prices.forEach((p, i) => {
      const x = i * stepX;
      const y = h - 10 - ((p - minP) / rng) * (h * 0.65);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      lastPx = x;
      lastPy = y;
    });
    ctx.stroke();

    // Animated scanning laser & pulsing live endpoint beacon
    const scanIdx = Math.floor(((brainState.phaseTime * 0.22) % 1) * (prices.length - 1));
    const scanX = scanIdx * stepX;
    const beamGrad = ctx.createLinearGradient(scanX - 24, 0, scanX + 2, 0);
    beamGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
    beamGrad.addColorStop(1, 'rgba(56, 189, 248, 0.22)');
    ctx.fillStyle = beamGrad;
    ctx.fillRect(Math.max(0, scanX - 24), 0, 26, h);

    const pulseBeacon = 2.6 + Math.sin(brainState.phaseTime * 5) * 0.9 + brainState.tradeBlink * 2.5;
    ctx.fillStyle = 'rgba(251, 191, 36, 0.28)';
    ctx.beginPath();
    ctx.arc(lastPx, lastPy, pulseBeacon * 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(lastPx, lastPy, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderDepthCurve(data) {
    const sized = sizeCanvas(document.getElementById('brain-curve-canvas'), 96);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);

    const score = Number(data?.fairValue?.score ?? 55);
    const xSpotRatio = Math.min(0.88, Math.max(0.18, score / 100));

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    for (let gy = 0.25; gy < 1; gy += 0.25) {
      ctx.beginPath();
      ctx.moveTo(0, h * gy);
      ctx.lineTo(w, h * gy);
      ctx.stroke();
    }

    // Cumulative execution payoff / RR curve
    ctx.beginPath();
    ctx.moveTo(10, h - 14);
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const x = 10 + t * (w - 24);
      const y = h - 14 - Math.pow(t, 1.45) * (h - 28);
      ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Fill area below curve
    ctx.lineTo(w - 14, h - 14);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.fill();

    // Spot execution marker dot
    const mx = 10 + xSpotRatio * (w - 24);
    const my = h - 14 - Math.pow(xSpotRatio, 1.45) * (h - 28);
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '10px JetBrains Mono';
    ctx.fillText(`CONFLUENCE ${score}%`, Math.max(12, mx - 44), Math.max(14, my - 10));
  }

  function renderMatrix(watchlist, tickBoost) {
    const sized = sizeCanvas(document.getElementById('brain-matrix-canvas'), 112);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);

    const rows = (watchlist && watchlist.length ? watchlist : [
      { symbol: 'XAU/USD', side: 'SCAN', pnlUsd: 0 },
      { symbol: 'BTC/USDT', side: 'SCAN', pnlUsd: 0 },
      { symbol: 'ETH/USDT', side: 'SCAN', pnlUsd: 0 },
      { symbol: 'SOL/USDT', side: 'SCAN', pnlUsd: 0 },
      { symbol: 'NIFTY50', side: 'SCAN', pnlUsd: 0 },
      { symbol: 'SENSEX', side: 'SCAN', pnlUsd: 0 }
    ]).slice(0, 8);

    const labelW = 64;
    const cols = 18;
    const cellW = Math.max(6, (w - labelW - 6) / cols - 2);
    const rowH = Math.max(10, (h - 8) / rows.length);

    rows.forEach((item, rIdx) => {
      const y = 4 + rIdx * rowH;
      ctx.fillStyle = item.side === 'LONG' ? '#10b981' : item.side === 'SHORT' ? '#f43f5e' : '#94a3b8';
      ctx.font = '9px JetBrains Mono';
      ctx.fillText(item.symbol.slice(0, 9), 2, y + rowH * 0.7);

      if (tickBoost && brainState.matrixSeed[rIdx]) {
        brainState.matrixSeed[rIdx].shift();
        const val = item.side === 'LONG' ? 2 : item.side === 'SHORT' ? -2 : (item.pnlUsd > 0 ? 1 : 0);
        brainState.matrixSeed[rIdx].push(val);
      }

      const rowHist = brainState.matrixSeed[rIdx] || [];
      for (let c = 0; c < cols; c++) {
        const cx = labelW + c * (cellW + 2);
        const stateVal = rowHist[c] ?? (item.side === 'LONG' && c > 12 ? 2 : item.side === 'SHORT' && c > 12 ? -2 : 0);
        if (stateVal === 2) ctx.fillStyle = '#10b981';
        else if (stateVal === -2) ctx.fillStyle = '#f43f5e';
        else if (stateVal === 1) ctx.fillStyle = '#fbbf24';
        else ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.fillRect(cx, y + 2, cellW, rowH - 4);
      }
    });
  }

  function renderQuantPrice(candles) {
    const sized = sizeCanvas(document.getElementById('brain-quant-price'), 122);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);
    if (!candles || candles.length < 3) return;

    const highs = candles.map(c => c.h);
    const lows = candles.map(c => c.l);
    const maxP = Math.max(...highs);
    const minP = Math.min(...lows);
    const rng = Math.max(1e-6, maxP - minP);
    const stepX = w / candles.length;

    candles.forEach((c, i) => {
      const x = i * stepX + stepX * 0.2;
      const bw = Math.max(2, stepX * 0.58);
      const yH = h - 8 - ((c.h - minP) / rng) * (h - 16);
      const yL = h - 8 - ((c.l - minP) / rng) * (h - 16);
      const yO = h - 8 - ((c.o - minP) / rng) * (h - 16);
      const yC = h - 8 - ((c.c - minP) / rng) * (h - 16);
      const up = c.c >= c.o;
      ctx.strokeStyle = up ? '#10b981' : '#f43f5e';
      ctx.fillStyle = up ? '#10b981' : '#f43f5e';
      ctx.beginPath();
      ctx.moveTo(x + bw / 2, yH);
      ctx.lineTo(x + bw / 2, yL);
      ctx.stroke();
      ctx.fillRect(x, Math.min(yO, yC), bw, Math.max(1.5, Math.abs(yC - yO)));
    });
  }

  function renderKalman(kalmanSeries) {
    const sized = sizeCanvas(document.getElementById('brain-kalman-canvas'), 170);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);
    if (!kalmanSeries || kalmanSeries.length < 3) return;

    const topH = h * 0.64;
    const botTop = h * 0.72;
    const botH = h * 0.25;

    const vals = kalmanSeries.flatMap(k => [k.upper, k.lower, k.price]);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const rng = Math.max(1e-6, maxV - minV);
    const stepX = w / (kalmanSeries.length - 1);

    const mapY = v => topH - 6 - ((v - minV) / rng) * (topH - 14);

    // ±2σ posterior envelope
    ctx.beginPath();
    kalmanSeries.forEach((k, i) => {
      const x = i * stepX;
      if (i === 0) ctx.moveTo(x, mapY(k.upper));
      else ctx.lineTo(x, mapY(k.upper));
    });
    for (let i = kalmanSeries.length - 1; i >= 0; i--) {
      ctx.lineTo(i * stepX, mapY(kalmanSeries[i].lower));
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.fill();

    // Raw observations
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    kalmanSeries.forEach((k, i) => {
      const x = i * stepX;
      const y = mapY(k.price);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Kalman filtered fair estimate
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    kalmanSeries.forEach((k, i) => {
      const x = i * stepX;
      const y = mapY(k.filtered);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Bottom: Standardized innovations histogram
    const zeroY = botTop + botH * 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.beginPath();
    ctx.moveTo(0, zeroY);
    ctx.lineTo(w, zeroY);
    ctx.stroke();

    const barW = Math.max(2, stepX * 0.65);
    kalmanSeries.forEach((k, i) => {
      const z = k.zScore || 0;
      const bh = (Math.abs(z) / 3.5) * (botH * 0.48);
      ctx.fillStyle = z >= 0 ? '#10b981' : '#f43f5e';
      ctx.fillRect(i * stepX, z >= 0 ? zeroY - bh : zeroY, barW, Math.max(1, bh));
    });

    // Animated Kalman radar scan cursor + pulsing live fair-value endpoint
    const scanProgress = (brainState.phaseTime * 0.18) % 1;
    const scanX = scanProgress * w;
    const scanIdx = Math.min(kalmanSeries.length - 1, Math.max(0, Math.round(scanProgress * (kalmanSeries.length - 1))));
    const scanY = mapY(kalmanSeries[scanIdx].filtered);

    const kBeam = ctx.createLinearGradient(scanX - 28, 0, scanX + 2, 0);
    kBeam.addColorStop(0, 'rgba(56, 189, 248, 0)');
    kBeam.addColorStop(1, 'rgba(56, 189, 248, 0.24)');
    ctx.fillStyle = kBeam;
    ctx.fillRect(Math.max(0, scanX - 28), 0, 30, h);

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(scanX, scanY, 2.3, 0, Math.PI * 2);
    ctx.fill();

    const endX = (kalmanSeries.length - 1) * stepX;
    const endY = mapY(kalmanSeries[kalmanSeries.length - 1].filtered);
    const haloR = 4.5 + Math.sin(brainState.phaseTime * 4.5) * 1.8 + brainState.tradeBlink * 5;
    ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.beginPath();
    ctx.arc(endX, endY, haloR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(endX, endY, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderPhasePortrait(wallet) {
    const sized = sizeCanvas(document.getElementById('brain-phase-canvas'), 148);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.18;
    const cy = h * 0.5;
    // Conic bias zone
    const grad = ctx.createLinearGradient(cx, 0, w, 0);
    grad.addColorStop(0, 'rgba(244, 63, 94, 0.28)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.04)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(w - 10, 12);
    ctx.lineTo(w - 10, h - 12);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, cy);
    ctx.lineTo(w, cy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px JetBrains Mono';
    ctx.fillText('↑ long UP', 10, 16);
    ctx.fillText('↓ short DN', 10, h - 10);

    const net = Number(wallet?.netDirectionalUsd || 0);
    const gross = Math.max(500, Number((wallet?.longExposureUsd || 0) + (wallet?.shortExposureUsd || 0)));
    const xRatio = Math.min(0.92, Math.max(0.25, 0.25 + (gross / Math.max(1000, wallet?.equity || 10000)) * 0.65));
    const yRatio = Math.max(-0.8, Math.min(0.8, net / Math.max(1, gross)));

    const px = w * xRatio;
    const py = cy - yRatio * (h * 0.36);

    ctx.strokeStyle = net >= 0 ? '#10b981' : '#f43f5e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();

    ctx.fillStyle = net >= 0 ? '#10b981' : '#f43f5e';
    ctx.beginPath();
    ctx.arc(px, py, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawQuantVerdictDial(canvas, score, verdict) {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = 190;
    const h = 118;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.84;
    const r = 72;
    const startA = Math.PI;
    const endA = Math.PI * 2;
    const clampScore = Math.max(0, Math.min(100, Number(score || 0)));

    // Segmented arc bands: 0-40 red, 40-60 amber, 60-80 cyan, 80-100 green
    const bands = [
      { from: 0, to: 0.4, color: 'rgba(220, 38, 38, 0.75)' },
      { from: 0.4, to: 0.6, color: 'rgba(245, 158, 11, 0.75)' },
      { from: 0.6, to: 0.8, color: 'rgba(56, 189, 248, 0.75)' },
      { from: 0.8, to: 1.0, color: 'rgba(16, 185, 129, 0.8)' }
    ];
    ctx.lineWidth = 10;
    for (const b of bands) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, startA + b.from * Math.PI, startA + b.to * Math.PI);
      ctx.strokeStyle = b.color;
      ctx.stroke();
    }

    // Tick marks
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
    ctx.lineWidth = 1;
    for (let t = 0; t <= 10; t++) {
      const a = startA + (t / 10) * Math.PI;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 10), cy + Math.sin(a) * (r - 10));
      ctx.lineTo(cx + Math.cos(a) * (r - 16), cy + Math.sin(a) * (r - 16));
      ctx.stroke();
    }

    // Needle
    const needleA = startA + (clampScore / 100) * Math.PI;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleA) * (r - 14), cy + Math.sin(needleA) * (r - 14));
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fill();

    // Big Score Number inside arc
    const scoreColor =
      verdict === 'CLEAN' || verdict === 'SAFE'
        ? '#10b981'
        : verdict === 'OK' || verdict === 'CAUTION'
          ? '#38bdf8'
          : verdict === 'RISKY' || verdict === 'HIGH_RISK'
            ? '#f59e0b'
            : '#ef4444';
    ctx.fillStyle = scoreColor;
    ctx.font = '800 28px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(Math.round(clampScore)), cx, cy - 22);

    ctx.fillStyle = '#64748b';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('0', cx - r - 6, cy + 12);
    ctx.textAlign = 'right';
    ctx.fillText('100', cx + r + 10, cy + 12);
  }
  window.drawQuantVerdictDial = drawQuantVerdictDial;

  let opMapNodes = [];
  let opMapHoverBound = false;

  function renderOperatorMap(data) {
    const canvas = document.getElementById('brain-opmap-canvas');
    const sized = sizeCanvas(canvas, 310);
    if (!sized) return;
    const { ctx, w, h } = sized;
    ctx.clearRect(0, 0, w, h);

    // Starfield / blueprint dots
    ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
    for (let i = 0; i < 42; i++) {
      const sx = ((i * 97 + 31) % 100) / 100 * w;
      const sy = ((i * 53 + 17) % 100) / 100 * h;
      ctx.fillRect(sx, sy, 1.3, 1.3);
    }

    const cx = w * 0.48;
    const cy = h * 0.5;
    const council = data.council || {};
    const votes = council.votes || [];
    const watchlist = data.watchlist || [];

    const nodes = [];
    const vp = data.verdictPanel || {};
    const coreColor = vp.verdict === 'CLEAN' ? '#10b981' : vp.verdict === 'OK' ? '#38bdf8' : vp.verdict === 'RISKY' ? '#f59e0b' : '#ef4444';

    nodes.push({
      id: 'CORE',
      label: `COUNCIL · ${vp.verdict || 'SCAN'}`,
      sub: `Score ${vp.score ?? 50}/100 · Action ${vp.action || 'HOLD'}`,
      x: cx,
      y: cy,
      r: 17,
      color: coreColor,
      ring: coreColor
    });

    // Inner ring: 5 Council Agents
    const agentRadius = Math.min(w, h) * 0.23;
    votes.forEach((v, idx) => {
      const a = -Math.PI / 2 + (idx / Math.max(1, votes.length)) * Math.PI * 2;
      const nx = cx + Math.cos(a) * agentRadius * 1.15;
      const ny = cy + Math.sin(a) * agentRadius * 0.88;
      const col = v.veto ? '#ef4444' : v.vote === 'BUY' ? '#10b981' : v.vote === 'SELL' ? '#f43f5e' : '#94a3b8';

      ctx.strokeStyle = col;
      ctx.globalAlpha = v.vote === 'HOLD' && !v.veto ? 0.28 : 0.72;
      ctx.lineWidth = v.vote === 'HOLD' ? 1.1 : 2.0;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      ctx.globalAlpha = 1;

      nodes.push({
        id: v.agent,
        label: v.agent.split(' ')[0].toUpperCase(),
        sub: `${v.veto ? 'VETO' : v.vote} (${v.confidence}%) — ${v.reason}`,
        x: nx,
        y: ny,
        r: 10,
        color: col,
        ring: col
      });
    });

    // Outer correlation clusters: OP-1 CRYPTO_MAJOR, OP-2 GOLD, OP-3 INDIA_INDEX
    const clusters = [
      { id: 'OP-1 · CRYPTO', color: '#f43f5e', cx: w * 0.17, cy: h * 0.34, rx: 66, syms: ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT', 'XRP/USDT'] },
      { id: 'OP-2 · GOLD', color: '#fbbf24', cx: w * 0.83, cy: h * 0.27, rx: 46, syms: ['XAU/USD'] },
      { id: 'OP-3 · INDIA', color: '#a855f7', cx: w * 0.82, cy: h * 0.74, rx: 58, syms: ['NIFTY50', 'BANKNIFTY', 'SENSEX', 'FINNIFTY'] }
    ];

    clusters.forEach(cl => {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = cl.color;
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.arc(cl.cx, cl.cy, cl.rx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = cl.color;
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(cl.id, cl.cx, cl.cy - cl.rx - 6);

      const items = cl.syms.map(s => watchlist.find(x => x.symbol === s) || { symbol: s, side: 'SCAN', notionalUsd: 0, pnlUsd: 0 });
      items.forEach((item, i) => {
        const a = (i / Math.max(1, items.length)) * Math.PI * 2 - 0.5;
        const rad = items.length === 1 ? 0 : cl.rx * 0.56;
        const ix = cl.cx + Math.cos(a) * rad;
        const iy = cl.cy + Math.sin(a) * rad;
        const col = item.side === 'LONG' ? '#10b981' : item.side === 'SHORT' ? '#f43f5e' : '#cbd5e1';

        ctx.strokeStyle = cl.color;
        ctx.globalAlpha = 0.25;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cl.cx, cl.cy);
        ctx.lineTo(ix, iy);
        ctx.stroke();
        ctx.globalAlpha = 1;

        nodes.push({
          id: item.symbol,
          label: item.symbol.replace('/USDT', ''),
          sub: `${item.side} · Notional $${Number(item.notionalUsd || 0).toFixed(0)} · PnL ${item.pnlUsd >= 0 ? '+' : ''}$${Number(item.pnlUsd || 0).toFixed(2)}`,
          x: ix,
          y: iy,
          r: item.side === 'SCAN' ? 6 : 9,
          color: col,
          ring: cl.color
        });
      });
    });

    // Draw all nodes
    for (const n of nodes) {
      ctx.fillStyle = 'rgba(6, 10, 18, 0.95)';
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = n.ring;
      ctx.lineWidth = n.id === 'CORE' ? 3 : 2;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = n.color;
      ctx.beginPath();
      ctx.arc(n.x, n.y, Math.max(2.5, n.r * 0.42), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#cbd5e1';
      ctx.font = n.id === 'CORE' ? '700 10px "JetBrains Mono", monospace' : '9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(n.label, n.x, n.y + n.r + 11);
    }

    opMapNodes = nodes;
    if (!opMapHoverBound && canvas) {
      opMapHoverBound = true;
      const tip = document.getElementById('brain-opmap-tooltip');
      canvas.addEventListener('mousemove', e => {
        if (!tip) return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const hit = opMapNodes.find(n => Math.hypot(mx - n.x, my - n.y) <= n.r + 7);
        if (hit) {
          tip.style.display = 'block';
          tip.style.left = `${Math.min(rect.width - 220, Math.max(8, mx + 12))}px`;
          tip.style.top = `${Math.max(8, my - 12)}px`;
          tip.innerHTML = `<strong>${hit.id}</strong><br/><span class="muted">${hit.sub}</span>`;
        } else {
          tip.style.display = 'none';
        }
      });
      canvas.addEventListener('mouseleave', () => {
        if (tip) tip.style.display = 'none';
      });
    }
  }

  let radarCache = { at: 0, items: [] };
  async function loadBrainDexRadar(force = false) {
    const el = document.getElementById('brain-dex-radar-list');
    if (!el) return;
    if (!force && Date.now() - radarCache.at < 30000 && radarCache.items.length > 0) {
      return;
    }
    try {
      const res = await fetch('/api/dex/radar?limit=6');
      if (!res.ok) return;
      const d = await res.json();
      const tokens = d.tokens || [];
      radarCache = { at: Date.now(), items: tokens };
      if (tokens.length === 0) {
        el.innerHTML = '<div class="empty-msg">No live Solana DEX pools returned right now.</div>';
        return;
      }
      el.innerHTML = tokens.map(t => {
        const ch = t.priceChange5m;
        const chStr = ch !== null && ch !== undefined ? `${ch >= 0 ? '+' : ''}${ch.toFixed(1)}%` : 'N/A';
        const liqStr = t.liquidityUsd ? `$${(t.liquidityUsd / 1000).toFixed(1)}K` : 'N/A';
        return `<div class="qo-radar-item">
          <div><strong>$${t.symbol}</strong> <span class="muted">${t.dexId}</span></div>
          <span class="muted">LIQ ${liqStr}</span>
          <span class="${(ch || 0) >= 0 ? 'green' : 'red'}">${chStr}</span>
          <button type="button" class="chip-btn" onclick="openDexFromBrain('${t.mint}')">SCAN →</button>
        </div>`;
      }).join('');
    } catch {
      el.innerHTML = '<div class="empty-msg">Solana DEX radar offline (check network).</div>';
    }
  }

  function renderQuantIntelligenceUI(data) {
    const q = data?.quant;
    if (!q) return;

    const integ = q.dataIntegrity || {};
    const integrityEl = document.getElementById('brain-data-integrity-pill');
    if (integrityEl) {
      integrityEl.textContent = integ.freshnessLabel || integ.classification || 'LIVE DATA';
      integrityEl.style.borderColor = integ.classification === 'LIVE DATA' ? 'rgba(16,185,129,0.5)' : 'rgba(245,158,11,0.5)';
      integrityEl.style.color = integ.classification === 'LIVE DATA' ? '#10b981' : '#fbbf24';
    }

    const freshEl = document.getElementById('brain-torus-freshness');
    if (freshEl) {
      freshEl.textContent = `DATA QUALITY ${integ.dataQualityScore ?? 0}/100 · ${integ.candleCount ?? 0} BARS`;
    }

    const narEl = document.getElementById('brain-ai-narrative');
    if (narEl && q.narrative) {
      narEl.textContent = q.narrative[brainState.narrativeLevel] || q.narrative.quick || '';
    }

    const probEl = document.getElementById('brain-prob-strip');
    const ss = q.scoreSystem || {};
    const ofSig = q.signals?.orderFlow || {};
    if (probEl) {
      const permCol = ss.executionPermission === 'GRANTED' ? '#10b981' : ss.executionPermission === 'BLOCKED_VETO' ? '#ef4444' : '#fbbf24';
      const ofCol = ofSig.flowBias === 'BULLISH' ? '#10b981' : ofSig.flowBias === 'BEARISH' ? '#f43f5e' : '#38bdf8';
      const ofLabel = ofSig.source === 'MCP_MULTI_VENUE'
        ? `MCP ${ofSig.liveVenuesCount || 0}V`
        : ofSig.source === 'INDIA_OPTION_FLOW'
          ? `NSE PCR ${ofSig.pcrOi ?? '—'}`
          : ofSig.source === 'LIVE_L2_TAPE'
            ? 'LIVE L2'
            : 'OHLCV';
      probEl.innerHTML = [
        { k: 'BULL PROB', v: `${ss.bullishProbability ?? 50}%`, c: '#10b981' },
        { k: 'BEAR PROB', v: `${ss.bearishProbability ?? 50}%`, c: '#f43f5e' },
        { k: 'AGREEMENT', v: `${ss.agentAgreementPct ?? 0}%`, c: '#38bdf8' },
        { k: `FLOW (${ofLabel})`, v: `${ofSig.flowBias || 'NEUTRAL'} ${ofSig.flowConfidence ?? 50}%`, c: ofCol },
        { k: 'VOL SCORE', v: `${ss.marketVolatilityScore ?? 0}/100`, c: '#a855f7' },
        { k: 'RISK SCORE', v: `${ss.riskScore ?? 0}/100`, c: ss.riskScore >= 70 ? '#f43f5e' : '#38bdf8' },
        { k: 'PERMISSION', v: ss.executionPermission || 'WAIT', c: permCol }
      ].map(cell => `<div class="brain-prob-cell"><span>${cell.k}</span><strong style="color:${cell.c}">${cell.v}</strong></div>`).join('');
    }

    const evList = q.events || [];
    const evCountEl = document.getElementById('brain-event-count');
    if (evCountEl) evCountEl.textContent = `${evList.length} ACTIVE EVENT${evList.length === 1 ? '' : 'S'}`;

    const evEl = document.getElementById('brain-event-timeline');
    if (evEl) {
      if (evList.length === 0) {
        evEl.innerHTML = '<div class="empty-msg">No structural or liquidity events triggered on current bar.</div>';
      } else {
        evEl.innerHTML = evList.map(ev => {
          const tStr = new Date(ev.timestamp || Date.now()).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
          const col = ev.severity === 'HIGH' ? '#f43f5e' : ev.bias === 'BULLISH' ? '#10b981' : '#fbbf24';
          return `<div class="brain-event-row ${ev.severity} ${ev.bias}">
            <span style="color:${col};font-weight:700;">${ev.type}</span>
            <div><strong>${ev.title}</strong><div class="muted">${ev.explanation} — <em>${ev.impact}</em></div></div>
            <span class="muted">${tStr}</span>
          </div>`;
        }).join('');
      }
    }

    // Trigger event-driven shockwaves when new high/medium events arrive
    const evKey = evList.map(e => e.id).join('|');
    if (evKey && evKey !== brainState.lastEventKey) {
      brainState.lastEventKey = evKey;
      evList.slice(0, 2).forEach(ev => {
        brainState.eventShockwaves.push({
          label: ev.type.replace('_', ' '),
          color: ev.severity === 'HIGH' ? '#f43f5e' : ev.bias === 'BULLISH' ? '#10b981' : '#38bdf8',
          progress: 0
        });
      });
    }
  }

  function renderBrainData(data, tickBoost) {
    if (!data) return;
    brainState.data = data;
    renderQuantIntelligenceUI(data);

    const w = data.wallet || {};
    const fv = data.fairValue || {};
    const vp = data.verdictPanel || {};
    const council = data.council || {};

    const activeOpenCount = Array.isArray(data.activePositions)
      ? data.activePositions.length
      : (Array.isArray(w.openPositions) ? w.openPositions.length : Number(w.activePositions ?? 0));
    if (
      (brainState.lastTradeCount >= 0 && w.totalTrades !== brainState.lastTradeCount) ||
      (brainState.lastOpenCount >= 0 && activeOpenCount !== brainState.lastOpenCount)
    ) {
      brainState.pulseStrength = 1;
      brainState.tradeBlink = 1;
    }
    brainState.lastTradeCount = w.totalTrades || 0;
    brainState.lastOpenCount = activeOpenCount;

    const setText = (id, val, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = val;
      if (cls) el.className = cls;
    };

    setText('brain-hero-badge', (data.symbol || 'AQ').replace(/[^A-Z0-9]/g, '').slice(0, 3));
    setText('brain-focus-sym', `${data.symbol} · ${data.timeframe}`);
    const regDetail = council.regime?.detailedRegime || data.regime || 'SCANNING';
    const stratProf = council.strategyProfile ? ` · ${council.strategyProfile}` : '';
    setText('brain-regime-pill', `${regDetail}${stratProf}`);
    const macroReg = data.macro?.overallRegime || 'NEUTRAL';
    const macroEl = document.getElementById('brain-macro-pill');
    if (macroEl) {
      const isGoodM = macroReg === 'DOVISH_LIQUIDITY' || macroReg === 'RISK_ON';
      const isBadM = macroReg === 'HAWKISH_TIGHTENING' || macroReg === 'RISK_OFF';
      macroEl.textContent = `MACRO: ${macroReg}${isGoodM ? ' (GOOD)' : isBadM ? ' (BAD)' : ''}`;
      macroEl.style.color = isGoodM ? '#10b981' : isBadM ? '#f43f5e' : '#93c5fd';
      macroEl.style.borderColor = isGoodM ? 'rgba(16,185,129,0.5)' : isBadM ? 'rgba(244,63,94,0.5)' : 'rgba(56,189,248,0.35)';
    }
    setText('brain-strategy-sub', data.strategyName || 'Multi-Agent Quant Council');
    const statusPill = document.getElementById('brain-bot-status-pill');
    if (statusPill) statusPill.textContent = data.running ? 'LIVE BOT' : 'STANDBY';
    setText('brain-scan-latency', `${data.latencyMs ?? 0} ms`);

    // 6-Tile Strip
    setText('brain-tile-equity', `$${Number(w.equity || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`);
    const netPnl = Number(w.totalNetPnl || 0);
    setText('brain-total-pnl', `${netPnl >= 0 ? '+' : ''}$${netPnl.toFixed(2)} net`, netPnl >= 0 ? 'green' : 'red');
    setText('brain-spot-tag', `$${Number(fv.spotPrice || 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}`);
    setText('brain-tile-fair', `Fair $${Number(fv.fairPrice || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`);
    setText('brain-edge-bps', `${fv.edgePct >= 0 ? '+' : ''}${Number(fv.edgePct || 0).toFixed(3)}%`, fv.edgePct >= 0 ? 'green' : 'red');
    setText('brain-confluence', `Verdict ${vp.score ?? 50}/100 (${vp.verdict || 'RISKY'})`);

    const rs = data.riskSnapshot || {};
    const rc = data.riskConfig || {};
    setText('brain-tile-heat', `${Number(rs.portfolioHeatPercent || 0).toFixed(1)}% / ${rc.maxPortfolioHeatPercent || 3}%`);
    setText('brain-matched-pct', `${Number(w.matchedBalancePct || 100).toFixed(1)}% BALANCED`);

    const openCount = (data.activePositions || []).length;
    setText('brain-fills-min', `${openCount} / ${rc.maxOpenPositions || 5}`);
    setText('brain-matrix-gap', w.netDirectionalUsd >= 0 ? `LONG +$${w.netDirectionalUsd.toFixed(0)}` : `SHORT -$${Math.abs(w.netDirectionalUsd).toFixed(0)}`);

    const trades = data.recentTrades || [];
    const gw = trades.filter(t => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
    const gl = Math.abs(trades.filter(t => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0));
    const pf = gl > 0 ? (gw / gl).toFixed(2) : (gw > 0 ? '9.99' : '0.00');
    setText('brain-winrate', `${Number(w.winRate || 0).toFixed(1)}%`, w.winRate >= 50 ? 'green' : 'amber');
    setText('brain-pf-sub', `PF ${pf} · ${w.totalTrades || 0} trades`);

    // Live Feed Strip (QuantOrb ticker style)
    const feedEl = document.getElementById('brain-live-feed-strip');
    if (feedEl) {
      const feedItems = [];
      feedItems.push(`<span class="${vp.verdict === 'CLEAN' ? 'green' : vp.verdict === 'DANGER' ? 'red' : 'amber'}"><strong>${vp.verdict || 'SCAN'}</strong> ${data.symbol} · score ${vp.score ?? 50}/100</span>`);
      for (const r of (data.rejections || []).slice(0, 3)) {
        feedItems.push(`<span class="red">HELD ${r.symbol}</span> <span class="muted">· ${r.reasons?.[0] || 'Filtered'}</span>`);
      }
      for (const p of (data.activePositions || []).slice(0, 3)) {
        feedItems.push(`<span class="${p.unrealizedPnl >= 0 ? 'green' : 'red'}">OPEN ${p.side} ${p.symbol} (${p.unrealizedPnl >= 0 ? '+' : ''}$${p.unrealizedPnl.toFixed(2)})</span>`);
      }
      feedEl.innerHTML = feedItems.join(' <span class="muted">|</span> ');
    }

    // Verdict Dial + 5-Pillar Bars + Red Flags + Caps + Scenario
    drawQuantVerdictDial(document.getElementById('brain-verdict-dial'), vp.score ?? 50, vp.verdict || 'RISKY');
    setText('brain-verdict-pill', vp.verdict || 'RISKY', `qo-verdict-pill ${vp.verdict || 'RISKY'}`);
    setText('brain-verdict-headline', council.summary || data.signal?.reason || 'Scanning structure & volume...');

    const pillarEl = document.getElementById('brain-pillar-bars');
    if (pillarEl) {
      const ps = vp.pillarScores || {};
      const rows = [
        { label: 'Trend & Macro', val: ps.trendMacro || 0, max: 25 },
        { label: 'Value & VWAP', val: ps.valueVwap || 0, max: 20 },
        { label: 'Liquidity & SMC', val: ps.liquidityStructure || 0, max: 25 },
        { label: 'Volume (RVOL)', val: ps.volumeRvol || 0, max: 15 },
        { label: 'MTF & Momentum', val: ps.mtfMomentum || 0, max: 15 }
      ];
      pillarEl.innerHTML = rows.map(r => {
        const pct = Math.min(100, Math.round((r.val / r.max) * 100));
        const col = pct >= 70 ? '#10b981' : pct >= 40 ? '#38bdf8' : '#ef4444';
        return `<div class="qo-bar-row">
          <span class="qo-bar-label">${r.label}</span>
          <div class="qo-bar-track"><div class="qo-bar-fill" style="width:${pct}%;background:${col};"></div></div>
          <span class="qo-bar-val">${r.val} / ${r.max}</span>
        </div>`;
      }).join('');
    }

    const flagsEl = document.getElementById('brain-flags-stack');
    if (flagsEl) {
      const rf = (vp.redFlags || []).map(f => `<div class="qo-flag-box">RED FLAG · ${f}</div>`);
      const cp = (vp.caps || []).map(c => `<div class="qo-flag-box cap">CAP · ${c}</div>`);
      flagsEl.innerHTML = rf.length || cp.length
        ? [...rf, ...cp].join('')
        : '<div class="qo-flag-box pass">ALL CLEAR · No active red flags or verdict caps on this setup.</div>';
    }

    const scenEl = document.getElementById('brain-scenario-box');
    if (scenEl) {
      if ((vp.openPositionsCount || 0) > 0) {
        scenEl.innerHTML = `<strong>SCENARIO, NOT A FORECAST</strong> If all ${vp.openPositionsCount} open positions hit stop-loss simultaneously, simulated equity drawdown is <strong>-$${Number(vp.worstCaseLossUsd || 0).toFixed(2)} (-${vp.worstCasePct || 0}%)</strong>.`;
      } else {
        scenEl.innerHTML = `<strong>SCENARIO, NOT A FORECAST</strong> Portfolio flat (0 open positions). Next qualified entry risks max <strong>${rc.riskPerTradePercent || 0.5}%</strong> equity with >= 1:${rc.minRiskRewardRatio || 2} R:R.`;
      }
    }

    // Scan & Council Log
    const councilEl = document.getElementById('brain-council-votes');
    if (councilEl) {
      const votes = council.votes || [];
      const models = council.modelBreakdown || [];
      const agentLines = votes.map(v => {
        const cls = v.veto ? 'veto' : v.vote === 'BUY' ? 'buy' : v.vote === 'SELL' ? 'sell' : '';
        return `<div class="qo-log-row"><span class="qo-log-tag ${cls}">${v.veto ? 'VETO' : v.vote}</span><span style="color:#e2e8f0;">${v.agent} (${v.confidence}%)</span><span class="muted">· ${v.reason}</span></div>`;
      });
      const opps = council.rankedOpportunities || [];
      const oppLine = opps.length
        ? [`<div class="qo-log-row"><span class="qo-log-tag link">TOP OPP</span><span>${opps.slice(0, 3).map(o => `${o.family}:${o.side}(${o.confidenceScore}%, EV +${o.expectedValueR}R)`).join(' · ')}</span></div>`]
        : [];
      const newsLine = council.newsReport
        ? [`<div class="qo-log-row"><span class="qo-log-tag score">NEWS</span><span>${council.newsReport.summary}</span></div>`]
        : [];
      const scoreLine = [`<div class="qo-log-row"><span class="qo-log-tag score">SCORE</span><span>${vp.score ?? 50} · ${vp.verdict || 'RISKY'} · Kalman z=${council.kalmanZScore ?? 0}</span></div>`];
      const flowLine = data.orderFlow
        ? [`<div class="qo-log-row"><span class="qo-log-tag ${data.orderFlow.flowBias === 'BULLISH' ? 'buy' : data.orderFlow.flowBias === 'BEARISH' ? 'sell' : ''}">FLOW · ${data.orderFlow.source}</span><span>${data.orderFlow.flowBias} (${data.orderFlow.flowConfidence}%) · ${data.orderFlow.summary} · ${data.orderFlow.microstructureSignal}</span></div>`]
        : [];
      councilEl.innerHTML = [...agentLines, ...flowLine, ...oppLine, ...newsLine, ...scoreLine].join('') || '<div class="muted">Warming up 15-agent intelligence...</div>';
    }

    const traceEl = document.getElementById('brain-decision-trace');
    if (traceEl) {
      const logs = data.decisionLogs || [];
      traceEl.innerHTML = logs.length
        ? logs.slice(0, 12).map(l => {
            const tm = new Date(l.timestamp).toLocaleTimeString([], { minute: '2-digit', second: '2-digit', hour12: false });
            const verb = l.level === 'TRADE' ? 'fill' : l.level === 'SIGNAL' ? 'edge' : l.level === 'WARN' ? 'risk' : l.level === 'ERROR' ? 'halt' : 'scan';
            const vCls = l.level === 'TRADE' ? 'green' : l.level === 'SIGNAL' ? 'cyan' : l.level === 'WARN' ? 'amber' : l.level === 'ERROR' ? 'red' : 'muted';
            return `<div class="brain-trace-row"><span class="muted">${tm}</span><span class="brain-trace-verb ${vCls}">${verb}</span><span class="muted">${l.message}</span></div>`;
          }).join('')
        : '<div class="empty-msg">Waiting for brain telemetry...</div>';
    }

    // Operator Map Inspector stats
    const aligned = (council.votes || []).filter(v => v.vote !== 'HOLD' && !v.veto).length;
    setText('brain-op-aligned', `${aligned} / ${(council.votes || []).length || 15}`);
    setText('brain-op-models', `${(council.rankedOpportunities || []).length || 0} / 10`);
    setText('brain-op-clusters', '3');
    setText('brain-op-z', `${Number(council.kalmanZScore || 0).toFixed(2)}`);
    setText('brain-op-score', `${vp.score ?? 50}`, vp.verdict === 'CLEAN' ? 'green' : vp.verdict === 'DANGER' ? 'red' : 'amber');
    setText('brain-op-verdict', vp.verdict || 'RISKY', `qo-verdict-pill ${vp.verdict || 'RISKY'}`);

    const opLogEl = document.getElementById('brain-opmap-log');
    if (opLogEl) {
      const lines = (council.modelBreakdown || []).map(m =>
        `<div class="qo-log-row"><span class="qo-log-tag ${m.vote === 'BUY' ? 'buy' : m.vote === 'SELL' ? 'sell' : ''}">${m.vote}</span><span>${m.id} (${Math.round(m.weight * 100)}%)</span></div>`
      );
      opLogEl.innerHTML = lines.join('') || '<div class="muted">No model signals yet.</div>';
    }

    // Guard Checks
    const guardEl = document.getElementById('brain-guard-checks');
    const guardBadge = document.getElementById('brain-guard-badge');
    if (guardEl) {
      const checks = data.guardChecks || [];
      const anyFail = checks.some(c => c.status === 'FAIL');
      if (guardBadge) {
        guardBadge.textContent = anyFail ? 'GUARD · HELD' : 'GUARD · PASS';
        guardBadge.style.color = anyFail ? '#f43f5e' : '#10b981';
      }
      guardEl.innerHTML = checks.map(c => `
        <div class="dex-check-item ${c.status}">
          <strong>${c.name}</strong>
          <span class="muted">${c.detail}</span>
        </div>
      `).join('');
    }

    setText('brain-trades-hr', Number(w.tradesPerHr || 0).toFixed(1));
    setText('brain-matrix-avg', `$${Number(w.avgTradePnl || 0).toFixed(2)}`);
    setText('brain-matrix-med', `$${Number(w.medianTradePnl || 0).toFixed(2)}`);
    setText('brain-matrix-imbal', `${Number(w.imbalancePct || 0).toFixed(1)}%`);

    const best = trades.length ? Math.max(...trades.map(t => t.pnl)) : 0;
    const worst = trades.length ? Math.min(...trades.map(t => t.pnl)) : 0;
    setText('brain-bowtie-best', `+$${best.toFixed(2)}`);
    setText('brain-bowtie-avg', `AVG $${Number(w.avgTradePnl || 0).toFixed(2)}`);
    setText('brain-bowtie-worst', `$${worst.toFixed(2)}`);

    setText('brain-torus-sig-line', `${council.action || 'HOLD'} · ${vp.verdict || 'SCAN'} (${vp.score ?? 50}/100)`);
    setText('brain-torus-inv-line', `LONG $${Number(w.longExposureUsd || 0).toFixed(0)} · SHORT $${Number(w.shortExposureUsd || 0).toFixed(0)}`);
    setText('brain-kalman-k', `NIS ${Number(fv.nis || 1).toFixed(2)} · K ${Number(fv.kalmanGain || 0.35).toFixed(3)}`);
    setText('brain-kalman-var', `POSTERIOR VAR: ${Number(fv.posteriorVariance || 0).toFixed(6)}`);
    setText('brain-kalman-rsi', `RSI: ${Number(fv.rsi || 50).toFixed(1)} · ADX: ${Number(fv.adx || 20).toFixed(1)}`);

    // Live executions & inventory bars
    const liveEl = document.getElementById('brain-live-trades');
    if (liveEl) {
      const openCards = (data.activePositions || []).map(p => `
        <div class="brain-trade-item ${p.side}">
          <div class="brain-trade-top">
            <span><span class="brain-trade-pill ${p.side === 'LONG' ? 'buy' : 'sell'}">OPEN ${p.side}</span> <strong>${p.symbol}</strong> <span class="mono muted">@ ${p.entryPrice.toFixed(2)}</span></span>
            <strong class="mono ${p.unrealizedPnl >= 0 ? 'green' : 'red'}">${p.unrealizedPnl >= 0 ? '+' : ''}$${p.unrealizedPnl.toFixed(2)}</strong>
          </div>
          <div class="muted mono" style="font-size:10px;margin-top:2px;">${p.reason} · mark ${p.markPrice.toFixed(2)}</div>
        </div>
      `);
      const settledCards = trades.slice(0, 5).map(t => {
        const win = t.pnl >= 0;
        return `
          <div class="brain-trade-item ${win ? 'WIN' : 'LOSS'}">
            <div class="brain-trade-top">
              <span><span class="brain-trade-pill settle">${win ? 'WIN' : 'LOSS'}</span> <strong>${t.symbol || data.symbol}</strong> <span class="mono muted">${t.type || 'LONG'}</span></span>
              <strong class="mono ${win ? 'green' : 'red'}">${win ? '+' : ''}$${Number(t.pnl).toFixed(2)}</strong>
            </div>
            <div class="muted mono" style="font-size:10px;margin-top:2px;">${t.exitReason}</div>
          </div>
        `;
      });
      const combined = [...openCards, ...settledCards];
      liveEl.innerHTML = combined.length ? combined.join('') : '<div class="empty-msg">No active or recent trades yet.</div>';
    }

    const barsEl = document.getElementById('brain-inventory-bars');
    if (barsEl) {
      const items = data.watchlist || [];
      const maxVal = Math.max(50, ...items.map(i => Math.max(i.notionalUsd || 0, Math.abs(i.pnlUsd || 0) * 10)));
      barsEl.innerHTML = items.map(i => {
        const wPct = Math.min(100, Math.max(6, ((i.notionalUsd || Math.abs(i.pnlUsd) * 8) / maxVal) * 100));
        const col = i.side === 'LONG' ? '#10b981' : i.side === 'SHORT' ? '#f43f5e' : (i.pnlUsd >= 0 ? '#38bdf8' : '#f59e0b');
        return `
          <div class="brain-inv-row mono">
            <span>${i.symbol}</span>
            <div class="brain-inv-track"><div class="brain-inv-fill" style="width:${wPct.toFixed(0)}%;background:${col};"></div></div>
            <strong class="${i.pnlUsd >= 0 ? 'green' : 'red'}" style="text-align:right;">${i.pnlUsd >= 0 ? '+' : ''}$${Number(i.pnlUsd || 0).toFixed(1)}</strong>
          </div>
        `;
      }).join('');
    }

    renderOperatorMap(data);
    renderBowtie(trades);
    renderEdgeOscillator(data.kalmanSeries);
    renderKalman(data.kalmanSeries);
  }

  let brainRefreshInflight = false;
  async function refreshBrain(tickBoost = false) {
    if (brainRefreshInflight) return;
    brainRefreshInflight = true;
    try {
      const sym = window.state?.symbol || '';
      const tf = window.state?.timeframe || '';
      const params = new URLSearchParams();
      if (sym) params.set('symbol', sym);
      if (tf) params.set('timeframe', tf);
      const q = params.toString() ? `?${params.toString()}` : '';
      const res = await fetch(`/api/worker/brain${q}`);
      if (!res.ok) return;
      const data = await res.json();
      renderBrainData(data, tickBoost);
    } catch {
      // Non-fatal
    } finally {
      brainRefreshInflight = false;
    }
  }

  function startBrainLoop() {
    if (!brainState.rafId) {
      brainState.rafId = requestAnimationFrame(renderTorusFrame);
    }
    void refreshBrain(true);
    void loadBrainDexRadar(false);
    if (!brainState.pollTimer) {
      brainState.pollTimer = setInterval(() => {
        const viewEl = document.getElementById('view-brain');
        if (viewEl && viewEl.classList.contains('active') && !document.hidden) {
          void refreshBrain(true);
        }
      }, 1800);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    const torusCanvas = document.getElementById('brain-torus-canvas');
    if (torusCanvas) {
      torusCanvas.addEventListener('mousedown', e => {
        brainState.dragging = true;
        brainState.lastMouseX = e.clientX;
        brainState.lastMouseY = e.clientY;
      });
      window.addEventListener('mousemove', e => {
        if (!brainState.dragging) return;
        const dx = e.clientX - brainState.lastMouseX;
        const dy = e.clientY - brainState.lastMouseY;
        brainState.lastMouseX = e.clientX;
        brainState.lastMouseY = e.clientY;
        brainState.torusAngleY += dx * 0.01;
        brainState.torusAngleX = Math.max(-1.4, Math.min(1.4, brainState.torusAngleX + dy * 0.01));
      });
      window.addEventListener('mouseup', () => { brainState.dragging = false; });
    }

    document.getElementById('btn-brain-refresh')?.addEventListener('click', () => {
      brainState.pulseStrength = 1;
      void refreshBrain(true);
      void loadBrainDexRadar(true);
    });
    document.getElementById('btn-brain-refresh-radar')?.addEventListener('click', () => {
      void loadBrainDexRadar(true);
    });
    document.getElementById('btn-brain-goto-dex')?.addEventListener('click', () => {
      window.switchAppView?.('dexshield');
    });
    document.getElementById('btn-brain-goto-terminal')?.addEventListener('click', () => {
      window.switchAppView?.('terminal');
    });

    document.getElementById('btn-brain-axis-lock')?.addEventListener('click', e => {
      brainState.axisLocked = !brainState.axisLocked;
      e.target.textContent = `◎ Axis Lock: ${brainState.axisLocked ? 'ON' : 'OFF'}`;
    });

    document.getElementById('btn-brain-pause')?.addEventListener('click', e => {
      brainState.paused = !brainState.paused;
      e.target.textContent = brainState.paused ? '▶ Live' : '⏸ Pause';
      e.target.classList.toggle('active', brainState.paused);
    });

    document.getElementById('btn-brain-zoom-in')?.addEventListener('click', () => {
      brainState.zoom = Math.min(1.85, brainState.zoom + 0.14);
    });
    document.getElementById('btn-brain-zoom-out')?.addEventListener('click', () => {
      brainState.zoom = Math.max(0.65, brainState.zoom - 0.14);
    });

    const intensityEl = document.getElementById('brain-anim-intensity');
    if (intensityEl) {
      intensityEl.value = brainState.intensity;
      intensityEl.addEventListener('change', e => {
        brainState.intensity = e.target.value;
      });
    }

    document.querySelectorAll('.brain-torus-controls [data-layer]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-layer');
        if (!key || !(key in brainState.layers)) return;
        brainState.layers[key] = !brainState.layers[key];
        btn.classList.toggle('active', brainState.layers[key]);
      });
    });

    document.querySelectorAll('#brain-narrative-tabs [data-level]').forEach(btn => {
      btn.addEventListener('click', () => {
        const lvl = btn.getAttribute('data-level');
        if (!lvl) return;
        brainState.narrativeLevel = lvl;
        document.querySelectorAll('#brain-narrative-tabs [data-level]').forEach(b => b.classList.toggle('active', b === btn));
        if (brainState.data) renderQuantIntelligenceUI(brainState.data);
      });
    });

    if (torusCanvas) {
      torusCanvas.addEventListener('wheel', e => {
        e.preventDefault();
        brainState.zoom = Math.max(0.65, Math.min(1.85, brainState.zoom - Math.sign(e.deltaY) * 0.08));
      }, { passive: false });

      const tip = document.getElementById('brain-torus-tooltip');
      torusCanvas.addEventListener('mousemove', e => {
        if (brainState.dragging || !tip) return;
        const rect = torusCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const hit = brainState.hitTargets.find(t => mx >= t.x && mx <= t.x + t.w && my >= t.y && my <= t.y + t.h);
        if (hit) {
          tip.style.display = 'block';
          tip.style.left = `${Math.min(rect.width - 230, Math.max(8, mx + 12))}px`;
          tip.style.top = `${Math.max(8, my - 10)}px`;
          tip.innerHTML = `<strong>${hit.title}</strong><div class="muted" style="margin-top:2px;">${hit.body}</div>`;
          torusCanvas.style.cursor = 'pointer';
        } else {
          tip.style.display = 'none';
          torusCanvas.style.cursor = 'grab';
        }
      });

      torusCanvas.addEventListener('mouseleave', () => {
        if (tip) tip.style.display = 'none';
      });

      torusCanvas.addEventListener('click', e => {
        const rect = torusCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const hit = brainState.hitTargets.find(t => mx >= t.x && mx <= t.x + t.w && my >= t.y && my <= t.y + t.h);
        const insp = document.getElementById('brain-node-inspector');
        if (hit && insp) {
          insp.textContent = hit.inspect;
          insp.classList.remove('muted');
        }
      });
    }

    const fsBtn = document.getElementById('btn-brain-torus-fullscreen');
    const torusCard = document.getElementById('brain-torus-card');
    if (fsBtn && torusCard) {
      const syncFsBtn = () => {
        const active = document.fullscreenElement === torusCard || torusCard.classList.contains('is-fullscreen');
        fsBtn.textContent = active ? '✕ Exit Fullscreen' : '⛶ Fullscreen';
      };
      fsBtn.addEventListener('click', async () => {
        const isNativeFs = document.fullscreenElement === torusCard;
        const isCssFs = torusCard.classList.contains('is-fullscreen');
        if (isNativeFs) {
          try { await document.exitFullscreen(); } catch {}
          torusCard.classList.remove('is-fullscreen');
        } else if (isCssFs) {
          torusCard.classList.remove('is-fullscreen');
        } else {
          torusCard.classList.add('is-fullscreen');
          if (torusCard.requestFullscreen) {
            try { await torusCard.requestFullscreen(); } catch {}
          }
        }
        syncFsBtn();
      });
      document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement) torusCard.classList.remove('is-fullscreen');
        syncFsBtn();
      });
      window.addEventListener('keydown', e => {
        if (e.key === 'Escape' && torusCard.classList.contains('is-fullscreen')) {
          torusCard.classList.remove('is-fullscreen');
          syncFsBtn();
        }
      });
    }
  });

  window.AetherBrain = {
    start: startBrainLoop,
    refresh: () => refreshBrain(true),
    pulse: () => {
      brainState.pulseStrength = 1;
      brainState.tradeBlink = 1;
    }
  };
})();
