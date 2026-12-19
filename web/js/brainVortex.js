/**
 * AetherQuant 3D Neural Particle Vortex Cockpit
 * Implements the Three.js r128/ESM Dual-Arm Logarithmic 3D Galaxy + Counter-Rotating Shell +
 * 3 Precessing Gyroscopic Rings + 240° Radial Telemetry Arc + Bezier Comet-Tail Electron Flux +
 * Hexagonal Risk Shield + 13 Orbiting Agent Nodes, wired to live /api/brain/vortex-state & SSE.
 */

const REGIMES = {
  BUY: { label: 'BUY', color: '#0ECB81', secondary: '#F59E0B', coreScore: 80, spinSpeed: 1.35, packetSpeed: 1.45, vetoActive: false, ladderSkew: 0.78 },
  SELL: { label: 'SELL', color: '#F6465D', secondary: '#FB7185', coreScore: 24, spinSpeed: 1.6, packetSpeed: 1.65, vetoActive: false, ladderSkew: -0.75 },
  VETO: { label: 'RISK VETO', color: '#F59E0B', secondary: '#F6465D', coreScore: 50, spinSpeed: 0.55, packetSpeed: 1.15, vetoActive: true, ladderSkew: 0.0 },
  NEUTRAL: { label: 'NEUTRAL', color: '#38BDF8', secondary: '#818CF8', coreScore: 54, spinSpeed: 0.72, packetSpeed: 0.8, vetoActive: false, ladderSkew: 0.08 }
};

const LEFT_COLORS = ['#38BDF8', '#0ECB81', '#14B8A6', '#A855F7', '#F6465D', '#3B82F6'];

class BrainVortexEngine {
  constructor() {
    this.container = null;
    this.mounted = false;
    this.paused = false;
    this.rafId = null;
    this.simMode = false;
    this.symbol = 'BTC/USDT';
    this.timeframe = '1h';
    this.liveState = null;

    this.currentMode = 'NEUTRAL';
    this.targetScore = 54;
    this.displayScore = 54;
    this.pulseEnergy = 0;
    this.vetoFlash = 0;

    // Three.js WebGL state
    this.THREE = null;
    this.useWebGL = false;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.vortexGroup = null;
    this.spiralPoints = null;
    this.shellPoints = null;
    this.coreMesh = null;
    this.spiralUniforms = null;
    this.shellUniforms = null;
    this.gyroRings = [];
    this.shockwaves = [];
    this.fallbackParticles = [];

    // Camera orbital state with inertial damping
    this.targetYaw = 0;
    this.targetPitch = 0.24;
    this.currentYaw = 0;
    this.currentPitch = 0.24;
    this.targetZoom = 340;
    this.currentZoom = 340;
    this.parallaxX = 0;
    this.parallaxY = 0;
    this.isDragging = false;
    this.lastMouseX = 0;
    this.lastMouseY = 0;

    // 2D HUD state
    this.W = 1000;
    this.H = 620;
    this.CX = 500;
    this.CY = 320;
    this.DPR = Math.min(window.devicePixelRatio || 1, 2);
    this.hudCanvas = null;
    this.hudCtx = null;
    this.ladderCanvas = null;
    this.ladderCtx = null;
    this.ladderBars = new Array(14).fill(0.2);

    this.leftSignals = [];
    this.rightDecisions = [];
    this.sparkCanvases = [];
    this.leftBadgeEls = [];
    this.leftValEls = [];
    this.rightCardEls = [];
    this.rightScoreEls = [];
    this.rightStatusEls = [];
    this.rightMetricEls = [];
    this.leftAnchors = [];
    this.rightAnchors = [];

    this.agents = [];
    this.hoveredAgent = null;
    this.packets = [];
    this.sparks = [];
    this.resizeObserver = null;
    this.resizeDebounce = null;
  }

  async mount(containerEl, opts = {}) {
    if (!containerEl) return;
    if (this.mounted) this.unmount();

    this.container = containerEl;
    this.symbol = opts.symbol || 'BTC/USDT';
    this.timeframe = opts.timeframe || '1h';
    this.mounted = true;
    this.paused = false;

    this.renderShellDom();
    this.initPacketsAndSparks();
    await this.initThreeVortex();
    this.bindEvents();
    this.handleResize();
    await this.fetchInitialState(this.symbol, this.timeframe);
    this.startLoop();
  }

  renderShellDom() {
    this.container.innerHTML = `
      <div class="bv-viewport" id="bv-viewport">
        <div class="bv-webgl-container" id="bv-webgl-container"></div>
        <canvas class="bv-hud-canvas" id="bv-hud-canvas"></canvas>

        <header class="bv-top-bar">
          <div class="bv-header-left">
            <div class="bv-header-title mono" id="bv-title-left">6 QUANT SIGNALS · 5,100 GPU PARTICLES · ELECTRON FLUX</div>
            <div class="bv-header-sub mono" id="bv-sub-left">${this.symbol} · ${this.timeframe.toUpperCase()} · LIVE QUANT TELEMETRY</div>
          </div>

          <div class="bv-controls-wrap">
            <div class="bv-state-pills" id="bv-state-pills">
              <button type="button" class="bv-state-pill" data-mode="BUY">BUY SURGE</button>
              <button type="button" class="bv-state-pill" data-mode="SELL">SELL BREAKDOWN</button>
              <button type="button" class="bv-state-pill" data-mode="VETO">RISK VETO</button>
              <button type="button" class="bv-state-pill active" data-mode="NEUTRAL">NEUTRAL DRIFT</button>
              <button type="button" class="bv-state-pill" data-mode="PULSE">PULSE BURST</button>
            </div>
            <button type="button" id="bv-mode-toggle" class="bv-mode-btn">LIVE TELEMETRY</button>
            <button type="button" id="bv-fullscreen-btn" class="bv-mode-btn" title="Toggle Fullscreen (Esc to exit)">⛶ FULL</button>
          </div>

          <div class="bv-header-right">
            <div class="bv-header-title mono">DATA QUALITY <span id="bv-quality">100</span>/100 · <span id="bv-fps">60</span> FPS</div>
            <div class="bv-header-sub mono">DECISION LADDER · <span id="bv-regime-label" class="bv-regime-tag">NEUTRAL</span></div>
          </div>
        </header>

        <aside class="bv-left-panel" id="bv-left-panel"></aside>

        <aside class="bv-right-panel">
          <div class="bv-ladder-box">
            <div class="bv-ladder-header mono">
              <span>CONVICTION SPECTRUM</span>
              <span id="bv-ladder-bias" style="color:#38BDF8;">+0.00 NET</span>
            </div>
            <canvas class="bv-ladder-canvas" id="bv-ladder-canvas"></canvas>
          </div>
          <div class="bv-decision-list" id="bv-decision-list"></div>
        </aside>

        <div class="bv-tooltip" id="bv-tooltip">
          <div class="tt-head" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;padding-bottom:4px;border-bottom:1px solid #1C2536;">
            <span class="mono" id="bv-tt-name" style="font-size:10px;font-weight:700;color:#38BDF8;">AGENT</span>
            <span class="mono" id="bv-tt-state" style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:2px;">WAIT</span>
          </div>
          <div class="mono" style="display:grid;grid-template-columns:1fr auto;row-gap:3px;column-gap:12px;font-size:10px;">
            <span style="color:#525E70;">CONFIDENCE</span><span id="bv-tt-conf" style="font-weight:600;text-align:right;">50%</span>
            <span style="color:#525E70;">VOTE WEIGHT</span><span id="bv-tt-weight" style="font-weight:600;text-align:right;">0.75x</span>
            <span style="color:#525E70;">LATENCY</span><span id="bv-tt-lat" style="font-weight:600;text-align:right;">1.2 ms</span>
          </div>
        </div>

        <div class="bv-drawer" id="bv-drawer">
          <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #1B2332;padding-bottom:6px;margin-bottom:8px;">
            <strong class="mono" id="bv-drawer-title" style="font-size:11px;color:#38BDF8;">NODE INSPECTOR</strong>
            <button type="button" id="bv-drawer-close" class="bv-state-pill">✕</button>
          </div>
          <div id="bv-drawer-body" class="mono" style="font-size:10px;color:#8B95A5;"></div>
        </div>

        <div class="bv-footer-hint mono">DRAG TO ORBIT · SCROLL TO ZOOM · DOUBLE-CLICK RESET · CLICK AGENT NODES TO INSPECT</div>
      </div>
    `;

    this.hudCanvas = this.container.querySelector('#bv-hud-canvas');
    this.hudCtx = this.hudCanvas?.getContext('2d') || null;
    this.ladderCanvas = this.container.querySelector('#bv-ladder-canvas');
    this.ladderCtx = this.ladderCanvas?.getContext('2d') || null;
  }

  initPacketsAndSparks() {
    this.packets = [];
    for (let side = 0; side < 2; side++) {
      for (let idx = 0; idx < 6; idx++) {
        for (let p = 0; p < 3; p++) {
          this.packets.push({ side, idx, t: (p / 3) + Math.random() * 0.25, speed: 0.22 + Math.random() * 0.14 });
        }
      }
    }
    this.sparks = [];
    for (let i = 0; i < 48; i++) {
      this.sparks.push({ active: false, x: 0, y: 0, vx: 0, vy: 0, life: 0 });
    }
  }

  async initThreeVortex() {
    const webglContainer = this.container.querySelector('#bv-webgl-container');
    if (!webglContainer) return;
    try {
      const THREE = await import('https://unpkg.com/three@0.170.0/build/three.module.js');
      if (!this.mounted) return;
      this.THREE = THREE;

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(this.DPR);
      renderer.setClearColor(0x000000, 0);
      webglContainer.appendChild(renderer.domElement);
      this.renderer = renderer;

      const scene = new THREE.Scene();
      this.scene = scene;
      const camera = new THREE.PerspectiveCamera(46, 1.5, 1, 2000);
      camera.position.set(0, 75, this.currentZoom);
      this.camera = camera;

      const vortexGroup = new THREE.Group();
      scene.add(vortexGroup);
      this.vortexGroup = vortexGroup;

      // LAYER A: 4,200-particle Dual-Arm Logarithmic 3D Galaxy / Accretion Spiral
      const spiralCount = 4200;
      const sPos = new Float32Array(spiralCount * 3);
      const sCol = new Float32Array(spiralCount * 3);
      const sSize = new Float32Array(spiralCount);
      const sRadius = new Float32Array(spiralCount);
      const sAngle = new Float32Array(spiralCount);
      const sSeed = new Float32Array(spiralCount);

      const cWhite = new THREE.Color('#FFFFFF');
      const cCyan = new THREE.Color('#38BDF8');
      const cSapphire = new THREE.Color('#2563EB');
      const cEmerald = new THREE.Color('#0ECB81');
      const cGold = new THREE.Color('#F59E0B');

      for (let i = 0; i < spiralCount; i++) {
        const arm = i % 2;
        const t = Math.pow(Math.random(), 0.78);
        const r = 14 + t * 158;
        const spinTwist = r * 0.042;
        const spread = (Math.random() - 0.5) * (0.42 + t * 0.55);
        const theta = arm * Math.PI + spinTwist + spread;
        const y = (Math.random() - 0.5) * (10 + (1 - t) * 26) * Math.exp(-r / 150);

        sPos[i * 3] = Math.cos(theta) * r;
        sPos[i * 3 + 1] = y;
        sPos[i * 3 + 2] = Math.sin(theta) * r;
        sRadius[i] = r;
        sAngle[i] = theta;
        sSeed[i] = Math.random() * 6.283;
        sSize[i] = (1.6 + Math.random() * 2.8) * (1.25 - t * 0.45);

        let col;
        if (r < 34) col = cWhite.clone().lerp(cCyan, r / 34);
        else {
          const pick = Math.random();
          col = pick < 0.36 ? cCyan : pick < 0.60 ? cSapphire : pick < 0.80 ? cEmerald : cGold;
        }
        sCol[i * 3] = col.r; sCol[i * 3 + 1] = col.g; sCol[i * 3 + 2] = col.b;
      }

      const spiralGeo = new THREE.BufferGeometry();
      spiralGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
      spiralGeo.setAttribute('aColor', new THREE.BufferAttribute(sCol, 3));
      spiralGeo.setAttribute('aSize', new THREE.BufferAttribute(sSize, 1));
      spiralGeo.setAttribute('aRadius', new THREE.BufferAttribute(sRadius, 1));
      spiralGeo.setAttribute('aAngle', new THREE.BufferAttribute(sAngle, 1));
      spiralGeo.setAttribute('aSeed', new THREE.BufferAttribute(sSeed, 1));

      this.spiralUniforms = {
        uTime: { value: 0 },
        uSpin: { value: 1.0 },
        uPulse: { value: 0.0 },
        uTint: { value: new THREE.Color('#38BDF8') },
        uTintMix: { value: 0.0 },
        uPixelRatio: { value: this.DPR }
      };

      const spiralMat = new THREE.ShaderMaterial({
        uniforms: this.spiralUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aRadius;
          attribute float aAngle;
          attribute float aSeed;
          uniform float uTime;
          uniform float uSpin;
          uniform float uPulse;
          uniform float uPixelRatio;
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            float angVel = (18.0 / (aRadius + 24.0)) * uSpin;
            float curAngle = aAngle + uTime * angVel;
            float rExpand = aRadius * (1.0 + uPulse * 0.09 * sin(aRadius * 0.06 - uTime * 6.0));
            float waveY = position.y + sin(uTime * 1.4 + aSeed + aRadius * 0.04) * (2.6 + uPulse * 4.0);
            vec3 pos = vec3(cos(curAngle) * rExpand, waveY, sin(curAngle) * rExpand);
            vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            float twinkle = 0.78 + 0.22 * sin(uTime * 3.0 + aSeed * 3.0);
            gl_PointSize = (aSize * (1.0 + uPulse * 0.35) * uPixelRatio * 290.0) / -mvPosition.z;
            vColor = aColor;
            vAlpha = twinkle * clamp(1.15 - (aRadius / 195.0), 0.22, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uTint;
          uniform float uTintMix;
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            float d = length(gl_PointCoord - vec2(0.5));
            if (d > 0.5) discard;
            float core = smoothstep(0.5, 0.05, d);
            float hot = smoothstep(0.22, 0.0, d);
            vec3 finalCol = mix(vColor, uTint, uTintMix) + vec3(hot * 0.45);
            gl_FragColor = vec4(finalCol, core * vAlpha * 0.92);
          }
        `
      });

      this.spiralPoints = new THREE.Points(spiralGeo, spiralMat);
      this.spiralPoints.rotation.x = 0.36;
      this.spiralPoints.rotation.z = -0.14;
      vortexGroup.add(this.spiralPoints);

      // LAYER B: 900-particle Counter-Rotating Spherical Shell
      const shellCount = 900;
      const shPos = new Float32Array(shellCount * 3);
      const shCol = new Float32Array(shellCount * 3);
      const shSize = new Float32Array(shellCount);
      const shSeed = new Float32Array(shellCount);
      const cPurple = new THREE.Color('#A855F7');

      for (let i = 0; i < shellCount; i++) {
        const theta = Math.random() * 2.0 * Math.PI;
        const phi = Math.acos(2.0 * Math.random() - 1.0);
        const r = 95 + Math.random() * 110;
        shPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        shPos[i * 3 + 1] = r * Math.cos(phi) * 0.72;
        shPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
        const col = i % 3 === 0 ? cCyan : (i % 3 === 1 ? cGold : cPurple);
        shCol[i * 3] = col.r; shCol[i * 3 + 1] = col.g; shCol[i * 3 + 2] = col.b;
        shSize[i] = 1.2 + Math.random() * 2.0;
        shSeed[i] = Math.random() * 6.283;
      }

      const shellGeo = new THREE.BufferGeometry();
      shellGeo.setAttribute('position', new THREE.BufferAttribute(shPos, 3));
      shellGeo.setAttribute('aColor', new THREE.BufferAttribute(shCol, 3));
      shellGeo.setAttribute('aSize', new THREE.BufferAttribute(shSize, 1));
      shellGeo.setAttribute('aSeed', new THREE.BufferAttribute(shSeed, 1));

      this.shellUniforms = { uTime: { value: 0 }, uPixelRatio: { value: this.DPR } };
      const shellMat = new THREE.ShaderMaterial({
        uniforms: this.shellUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aSeed;
          uniform float uTime;
          uniform float uPixelRatio;
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            vec3 p = position * (1.0 + 0.04 * sin(uTime * 1.1 + aSeed));
            vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            gl_PointSize = (aSize * uPixelRatio * 240.0) / -mvPosition.z;
            vColor = aColor;
            vAlpha = 0.42 + 0.35 * sin(uTime * 2.2 + aSeed);
          }
        `,
        fragmentShader: `
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            float d = length(gl_PointCoord - vec2(0.5));
            if (d > 0.5) discard;
            float a = smoothstep(0.5, 0.08, d) * vAlpha;
            gl_FragColor = vec4(vColor, a);
          }
        `
      });

      this.shellPoints = new THREE.Points(shellGeo, shellMat);
      vortexGroup.add(this.shellPoints);

      // LAYER C: Central Energy Singularity Core
      this.coreMesh = new THREE.Mesh(
        new THREE.SphereGeometry(12, 24, 24),
        new THREE.MeshBasicMaterial({ color: 0x38BDF8, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending })
      );
      vortexGroup.add(this.coreMesh);

      // LAYER D: 3 Precessing Gyroscopic Rings with Traveling Beads
      this.gyroRings = [];
      [
        { radius: 112, color: 0xF59E0B, rx: 0.75, ry: 0.2, speed: 0.28 },
        { radius: 138, color: 0x38BDF8, rx: -0.62, ry: 0.5, speed: -0.22 },
        { radius: 164, color: 0xA855F7, rx: 0.44, ry: -0.6, speed: 0.16 }
      ].forEach(cfg => {
        const ringGroup = new THREE.Group();
        const pts = [];
        for (let s = 0; s <= 128; s++) {
          const a = (s / 128) * Math.PI * 2;
          pts.push(new THREE.Vector3(Math.cos(a) * cfg.radius, 0, Math.sin(a) * cfg.radius));
        }
        ringGroup.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: cfg.color, transparent: true, opacity: 0.34, blending: THREE.AdditiveBlending })
        ));
        const bead = new THREE.Mesh(
          new THREE.SphereGeometry(2.4, 12, 12),
          new THREE.MeshBasicMaterial({ color: 0xFFFFFF, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending })
        );
        ringGroup.add(bead);
        ringGroup.rotation.set(cfg.rx, cfg.ry, 0);
        vortexGroup.add(ringGroup);
        this.gyroRings.push({ group: ringGroup, bead, radius: cfg.radius, speed: cfg.speed, angle: Math.random() * 6.28 });
      });

      // LAYER E: 4-slot Shockwave Pool
      this.shockwaves = [];
      for (let i = 0; i < 4; i++) {
        const swMesh = new THREE.Mesh(
          new THREE.RingGeometry(10, 12.2, 64),
          new THREE.MeshBasicMaterial({ color: 0x38BDF8, side: THREE.DoubleSide, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        swMesh.rotation.x = Math.PI / 2;
        vortexGroup.add(swMesh);
        this.shockwaves.push({ mesh: swMesh, active: false, progress: 0 });
      }
      this.useWebGL = true;
    } catch {
      this.useWebGL = false;
      this.fallbackParticles = [];
      const colors = ['#38BDF8', '#2563EB', '#0ECB81', '#F59E0B', '#FFFFFF'];
      for (let i = 0; i < 700; i++) {
        const arm = i % 2;
        const r = 16 + Math.pow(Math.random(), 0.8) * 155;
        const a = arm * Math.PI + r * 0.045 + (Math.random() - 0.5) * 0.6;
        this.fallbackParticles.push({ r, a, y: (Math.random() - 0.5) * 28, size: 1 + Math.random() * 2, color: colors[i % colors.length] });
      }
    }
  }

  async fetchInitialState(symbol, timeframe) {
    if (symbol) this.symbol = symbol;
    if (timeframe) this.timeframe = timeframe;
    const subLeft = this.container?.querySelector('#bv-sub-left');
    if (subLeft) subLeft.textContent = `${this.symbol} · ${this.timeframe.toUpperCase()} · ${this.simMode ? 'SIM TEST' : 'LIVE QUANT TELEMETRY'}`;
    try {
      const res = await fetch(`/api/brain/vortex-state?symbol=${encodeURIComponent(this.symbol)}&timeframe=${encodeURIComponent(this.timeframe)}`);
      if (!res.ok) return;
      const snap = await res.json();
      this.applySnapshot(snap);
    } catch {}
  }

  applySnapshot(snap) {
    if (!snap) return;
    this.liveState = snap;
    const qEl = this.container?.querySelector('#bv-quality');
    if (qEl) qEl.textContent = String(snap.dataQuality ?? 100);

    // Map VortexMode -> REGIMES key
    const modeMap = { BUY_SURGE: 'BUY', SELL_BREAKDOWN: 'SELL', RISK_VETO: 'VETO', NEUTRAL_DRIFT: 'NEUTRAL' };
    this.setVisualMode(modeMap[snap.vortexMode] || 'NEUTRAL', snap.convictionScore, snap.vetoReason);

    // Update 6 Left Signal Cards
    this.leftSignals = (snap.inputs || []).map((inp, i) => ({
      id: inp.id,
      name: inp.label,
      valText: `${inp.valueText} · ${inp.statusTag}`,
      color: LEFT_COLORS[i % LEFT_COLORS.length],
      data: inp.sparkline || [50, 50]
    }));
    this.rebuildLeftPanel();

    // Update 6 Right Decision Cards
    this.rightDecisions = (snap.decisionCards || []).map(c => ({
      score: c.score,
      status: c.action,
      title: c.title,
      metric: c.subtitle,
      color: c.action === 'BUY' ? '#0ECB81' : c.action === 'SELL' ? '#F6465D' : '#F59E0B'
    }));
    this.rebuildRightPanel();

    // Update 13 Orbiting Agents
    const palette = ['#38BDF8', '#0ECB81', '#14B8A6', '#F59E0B', '#3B82F6', '#A855F7'];
    const incomingNodes = snap.nodes || [];
    if (this.agents.length === 0) {
      this.agents = incomingNodes.map((n, i) => {
        const ringIdx = i % 3;
        return {
          ...n,
          name: n.label,
          angle: (i / Math.max(1, incomingNodes.length)) * Math.PI * 2,
          speed: (0.09 + (i % 4) * 0.025) * (ringIdx === 1 ? -1 : 1),
          radius: ringIdx === 0 ? 155 : ringIdx === 1 ? 210 : 255,
          tiltX: ringIdx === 0 ? 0.58 : ringIdx === 1 ? -0.46 : 0.34,
          color: n.vote === 'BUY' ? '#0ECB81' : n.vote === 'SELL' ? '#F6465D' : n.vote === 'VETO' ? '#F59E0B' : palette[i % palette.length],
          sx: 0, sy: 0, sz: 0, scale: 1, alpha: 1
        };
      });
    } else {
      incomingNodes.forEach((n, i) => {
        if (this.agents[i]) {
          Object.assign(this.agents[i], n, {
            name: n.label,
            color: n.vote === 'BUY' ? '#0ECB81' : n.vote === 'SELL' ? '#F6465D' : n.vote === 'VETO' ? '#F59E0B' : palette[i % palette.length]
          });
        }
      });
    }

    this.updateAnchors();
    this.drawSparklines();
  }

  rebuildLeftPanel() {
    const leftPanel = this.container?.querySelector('#bv-left-panel');
    if (!leftPanel) return;
    leftPanel.innerHTML = '';
    this.sparkCanvases = [];
    this.leftBadgeEls = [];
    this.leftValEls = [];

    this.leftSignals.forEach(sig => {
      const row = document.createElement('div');
      row.className = 'bv-signal-row';
      const card = document.createElement('div');
      card.className = 'bv-signal-card';
      card.style.setProperty('--card-accent', sig.color + '55');
      card.innerHTML = `
        <div class="bv-signal-head">
          <span class="bv-signal-name mono">${sig.name}</span>
          <span class="bv-signal-val mono">${sig.valText}</span>
        </div>
        <canvas class="bv-spark-canvas"></canvas>
      `;
      const badge = document.createElement('div');
      badge.className = 'bv-signal-badge mono';
      badge.textContent = sig.id;
      badge.style.background = sig.color;
      row.appendChild(card);
      row.appendChild(badge);
      leftPanel.appendChild(row);
      this.sparkCanvases.push(card.querySelector('canvas'));
      this.leftValEls.push(card.querySelector('.bv-signal-val'));
      this.leftBadgeEls.push(badge);
    });
  }

  rebuildRightPanel() {
    const list = this.container?.querySelector('#bv-decision-list');
    if (!list) return;
    list.innerHTML = '';
    this.rightCardEls = [];
    this.rightScoreEls = [];
    this.rightStatusEls = [];

    this.rightDecisions.forEach(dec => {
      const card = document.createElement('div');
      card.className = 'bv-decision-card';
      card.style.setProperty('--dec-border', dec.color + '55');
      card.innerHTML = `
        <div class="bv-score-box mono" style="background:${dec.color};">${dec.score}</div>
        <div class="bv-decision-info">
          <div class="bv-decision-title mono" style="color:${dec.color};">${dec.status} · ${dec.title}</div>
          <div class="bv-decision-metric mono">${dec.metric}</div>
        </div>
      `;
      list.appendChild(card);
      this.rightCardEls.push(card);
      this.rightScoreEls.push(card.querySelector('.bv-score-box'));
      this.rightStatusEls.push(card.querySelector('.bv-decision-title'));
    });
  }

  setVisualMode(mode, scoreOverride, vetoReason) {
    this.currentMode = REGIMES[mode] ? mode : 'NEUTRAL';
    const reg = REGIMES[this.currentMode];
    this.targetScore = scoreOverride !== undefined ? scoreOverride : reg.coreScore;

    this.container?.querySelectorAll('.bv-state-pill[data-mode]').forEach(b => {
      if (b.dataset.mode !== 'PULSE') b.classList.toggle('active', b.dataset.mode === this.currentMode);
    });

    const regimeLabel = this.container?.querySelector('#bv-regime-label');
    if (regimeLabel) {
      regimeLabel.textContent = vetoReason ? vetoReason : reg.label;
      regimeLabel.style.color = reg.color;
    }
    const ladderBias = this.container?.querySelector('#bv-ladder-bias');
    if (ladderBias) {
      ladderBias.textContent = `${reg.ladderSkew >= 0 ? '+' : ''}${reg.ladderSkew.toFixed(2)} NET`;
      ladderBias.style.color = reg.color;
    }

    if (this.useWebGL && this.spiralUniforms && this.coreMesh) {
      this.spiralUniforms.uTint.value.set(reg.color);
      this.spiralUniforms.uTintMix.value = this.currentMode === 'BUY' ? 0.08 : 0.42;
      this.coreMesh.material.color.set(reg.color);
    }
    this.triggerShockwave(reg.color);
  }

  triggerShockwave(hexColor) {
    this.pulseEnergy = 1.0;
    if (!this.useWebGL || this.shockwaves.length === 0) return;
    const slot = this.shockwaves.find(s => !s.active) || this.shockwaves[0];
    slot.active = true;
    slot.progress = 0;
    slot.mesh.material.color.set(hexColor);
    slot.mesh.scale.set(1, 1, 1);
  }

  bindEvents() {
    const vp = this.container.querySelector('#bv-viewport');
    if (vp && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        clearTimeout(this.resizeDebounce);
        this.resizeDebounce = setTimeout(() => this.handleResize(), 40);
      });
      this.resizeObserver.observe(vp);
    }

    const webgl = this.container.querySelector('#bv-webgl-container');
    webgl?.addEventListener('mousedown', e => {
      this.isDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });

    webgl?.addEventListener('dblclick', () => {
      this.targetYaw = 0;
      this.targetPitch = 0.24;
      this.targetZoom = 340;
    });

    webgl?.addEventListener('wheel', e => {
      e.preventDefault();
      this.targetZoom = Math.max(200, Math.min(520, this.targetZoom + e.deltaY * 0.28));
    }, { passive: false });

    webgl?.addEventListener('click', () => {
      if (this.hoveredAgent) this.openDrawer(this.hoveredAgent);
    });

    window.addEventListener('mousemove', this._onMouseMove = e => {
      if (!this.hudCanvas || !this.mounted) return;
      const rect = this.hudCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= 0 && x <= this.W && y >= 0 && y <= this.H) {
        this.parallaxX = ((x / this.W) - 0.5) * 0.25;
        this.parallaxY = ((y / this.H) - 0.5) * 0.18;
      }
      if (this.isDragging) {
        this.targetYaw += (e.clientX - this.lastMouseX) * 0.006;
        this.targetPitch = Math.max(-0.85, Math.min(1.1, this.targetPitch + (e.clientY - this.lastMouseY) * 0.005));
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      }

      let found = null;
      let bestDist = 22;
      for (const ag of this.agents) {
        const d = Math.hypot(x - ag.sx, y - ag.sy);
        if (d < bestDist) { bestDist = d; found = ag; }
      }
      this.hoveredAgent = found;
      const tip = this.container?.querySelector('#bv-tooltip');
      if (tip) {
        if (found) {
          tip.style.left = `${found.sx}px`;
          tip.style.top = `${found.sy}px`;
          this.container.querySelector('#bv-tt-name').textContent = found.name;
          this.container.querySelector('#bv-tt-conf').textContent = `${found.score}%`;
          this.container.querySelector('#bv-tt-weight').textContent = `${found.weight}x`;
          this.container.querySelector('#bv-tt-lat').textContent = `${found.latencyMs} ms`;
          const st = this.container.querySelector('#bv-tt-state');
          st.textContent = found.vote;
          st.style.color = found.color;
          st.style.background = `${found.color}22`;
          tip.classList.add('visible');
        } else {
          tip.classList.remove('visible');
        }
      }
    });
    window.addEventListener('mouseup', this._onMouseUp = () => { this.isDragging = false; });

    this.container.querySelector('#bv-drawer-close')?.addEventListener('click', () => {
      this.container.querySelector('#bv-drawer')?.classList.remove('open');
    });

    this.container.querySelector('#bv-mode-toggle')?.addEventListener('click', () => {
      this.simMode = !this.simMode;
      const btn = this.container.querySelector('#bv-mode-toggle');
      const pills = this.container.querySelector('#bv-state-pills');
      if (btn) {
        btn.textContent = this.simMode ? 'SIM TEST' : 'LIVE TELEMETRY';
        btn.classList.toggle('sim', this.simMode);
      }
      pills?.classList.toggle('open', this.simMode);
      if (!this.simMode) void this.fetchInitialState();
    });

    const toggleFs = forceOff => {
      const sub = document.getElementById('sub-brain') || this.container;
      if (!sub) return;
      const on = forceOff === true ? false : !sub.classList.contains('is-fullscreen');
      sub.classList.toggle('is-fullscreen', on);
      const fsBtn = this.container.querySelector('#bv-fullscreen-btn');
      if (fsBtn) fsBtn.textContent = on ? '✕ EXIT FULL' : '⛶ FULL';
      setTimeout(() => this.handleResize(), 40);
    };
    this.container.querySelector('#bv-fullscreen-btn')?.addEventListener('click', () => toggleFs());
    window.addEventListener('keydown', this._onEscFs = e => {
      if (e.key === 'Escape') toggleFs(true);
    });

    this.container.querySelector('#bv-state-pills')?.addEventListener('click', e => {
      const btn = e.target.closest('.bv-state-pill');
      if (!btn) return;
      const mode = btn.dataset.mode;
      if (mode === 'PULSE') {
        this.triggerShockwave(REGIMES[this.currentMode].color);
        return;
      }
      this.setVisualMode(mode);
    });

    window.addEventListener('aether-brain-pulse', this._onPulse = ev => {
      if (this.simMode || this.paused) return;
      const pulse = ev.detail;
      if (!pulse) return;
      this.triggerShockwave(pulse.signalType === 'RISK_VETO' ? '#F59E0B' : '#38BDF8');
      if (pulse.signalType === 'RISK_VETO') {
        this.setVisualMode('VETO', undefined, `VETO: ${pulse.reason}`);
      }
    });

    document.addEventListener('visibilitychange', this._onVis = () => {
      if (document.visibilityState === 'hidden') this.pause();
      else if (this.mounted) this.resume();
    });
  }

  openDrawer(ag) {
    const drawer = this.container?.querySelector('#bv-drawer');
    const title = this.container?.querySelector('#bv-drawer-title');
    const body = this.container?.querySelector('#bv-drawer-body');
    if (!drawer || !title || !body) return;
    title.textContent = `${ag.name} (${ag.vote})`;
    body.innerHTML = `
      <div style="color:#E6EDF3;margin-bottom:8px;">${ag.summary || 'Active agent'}</div>
      <div>Score: <strong>${ag.score}/100</strong></div>
      <div>Weight: <strong>${ag.weight}x</strong></div>
      <div>Latency: <strong>${ag.latencyMs} ms</strong></div>
      <pre style="margin-top:10px;background:#05070B;border:1px solid #1B2332;padding:8px;overflow:auto;">${JSON.stringify(ag, null, 2)}</pre>
    `;
    drawer.classList.add('open');
  }

  handleResize() {
    const vp = this.container?.querySelector('#bv-viewport');
    if (!vp || !this.hudCanvas) return;
    this.W = Math.max(480, vp.clientWidth);
    this.H = Math.max(520, vp.clientHeight);
    this.CX = this.W * 0.5;
    this.CY = this.H * 0.52;

    this.hudCanvas.width = Math.floor(this.W * this.DPR);
    this.hudCanvas.height = Math.floor(this.H * this.DPR);
    this.hudCtx?.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);

    if (this.useWebGL && this.renderer && this.camera) {
      this.camera.aspect = this.W / this.H;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(this.W, this.H);
    }
    this.updateAnchors();
    this.drawSparklines();
  }

  updateAnchors() {
    const vpRect = this.container?.querySelector('#bv-viewport')?.getBoundingClientRect();
    if (!vpRect) return;
    this.leftAnchors = this.leftBadgeEls.map(el => {
      const r = el.getBoundingClientRect();
      return { x: r.right - vpRect.left + 4, y: r.top - vpRect.top + r.height * 0.5 };
    });
    this.rightAnchors = this.rightCardEls.map(el => {
      const r = el.getBoundingClientRect();
      return { x: r.left - vpRect.left - 4, y: r.top - vpRect.top + r.height * 0.5 };
    });
  }

  drawSparklines() {
    for (let i = 0; i < this.leftSignals.length; i++) {
      const sig = this.leftSignals[i];
      const c = this.sparkCanvases[i];
      if (!c) continue;
      const rect = c.getBoundingClientRect();
      if (rect.width === 0) continue;
      const cw = Math.floor(rect.width * this.DPR);
      const ch = Math.floor(rect.height * this.DPR);
      if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, cw, ch);
      const len = sig.data.length;
      if (len < 2) continue;
      const stepX = cw / (len - 1);
      const grad = ctx.createLinearGradient(0, 0, 0, ch);
      grad.addColorStop(0, sig.color + '44');
      grad.addColorStop(1, sig.color + '00');
      ctx.beginPath();
      for (let k = 0; k < len; k++) {
        const x = k * stepX;
        const y = ch - (sig.data[k] / 100) * (ch - 4) - 2;
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = sig.color;
      ctx.lineWidth = 1.5 * this.DPR;
      ctx.stroke();
      ctx.lineTo(cw, ch);
      ctx.lineTo(0, ch);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }
  }

  drawDecisionLadder() {
    if (!this.ladderCanvas || !this.ladderCtx) return;
    const rect = this.ladderCanvas.getBoundingClientRect();
    if (rect.width === 0) return;
    const cw = Math.floor(rect.width * this.DPR);
    const ch = Math.floor(rect.height * this.DPR);
    if (this.ladderCanvas.width !== cw || this.ladderCanvas.height !== ch) {
      this.ladderCanvas.width = cw; this.ladderCanvas.height = ch;
    }
    this.ladderCtx.clearRect(0, 0, cw, ch);
    const skew = REGIMES[this.currentMode].ladderSkew;
    const n = this.ladderBars.length;
    const gap = 3 * this.DPR;
    const bw = (cw - gap * (n - 1)) / n;
    for (let i = 0; i < n; i++) {
      const norm = (i / (n - 1)) * 2 - 1;
      const target = Math.max(0.1, Math.min(0.96, Math.exp(-Math.pow(norm - skew, 2) * 2.4) * 0.92));
      this.ladderBars[i] += (target - this.ladderBars[i]) * 0.12;
      const bh = Math.max(4 * this.DPR, this.ladderBars[i] * (ch - 4 * this.DPR));
      this.ladderCtx.fillStyle = i < 5 ? '#F6465D' : i < 9 ? '#F59E0B' : '#0ECB81';
      this.ladderCtx.fillRect(i * (bw + gap), ch - bh, bw, bh);
    }
  }

  startLoop() {
    if (this.rafId !== null) return;
    let lastTime = performance.now();
    let fpsFrames = 0;
    let fpsTimer = 0;

    const animate = now => {
      if (!this.mounted || this.paused || document.visibilityState === 'hidden') {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const time = now * 0.001;

      fpsFrames++;
      fpsTimer += dt;
      if (fpsTimer >= 0.5) {
        const fpsEl = this.container?.querySelector('#bv-fps');
        if (fpsEl) fpsEl.textContent = String(Math.round(fpsFrames / fpsTimer));
        fpsFrames = 0; fpsTimer = 0;
      }

      const reg = REGIMES[this.currentMode];
      this.displayScore += (this.targetScore - this.displayScore) * 0.08;
      this.pulseEnergy = Math.max(0, this.pulseEnergy - dt * 1.35);
      this.vetoFlash = Math.max(0, this.vetoFlash - dt * 2.5);
      this.currentYaw += (this.targetYaw + this.parallaxX - this.currentYaw) * 0.06;
      this.currentPitch += (this.targetPitch + this.parallaxY - this.currentPitch) * 0.06;
      this.currentZoom += (this.targetZoom - this.currentZoom) * 0.08;

      if (this.useWebGL && this.renderer && this.scene && this.camera) {
        this.spiralUniforms.uTime.value = time;
        this.spiralUniforms.uSpin.value += (reg.spinSpeed - this.spiralUniforms.uSpin.value) * 0.05;
        this.spiralUniforms.uPulse.value = this.pulseEnergy;
        this.shellUniforms.uTime.value = time;
        this.shellPoints.rotation.y = -time * 0.08;
        this.shellPoints.rotation.x = Math.sin(time * 0.2) * 0.15;

        for (let i = 0; i < this.gyroRings.length; i++) {
          const r = this.gyroRings[i];
          r.group.rotation.z += dt * 0.06 * (i % 2 === 0 ? 1 : -1);
          r.angle += dt * r.speed * reg.spinSpeed * 2.4;
          r.bead.position.set(Math.cos(r.angle) * r.radius, 0, Math.sin(r.angle) * r.radius);
        }
        for (const sw of this.shockwaves) {
          if (!sw.active) continue;
          sw.progress += dt * 1.15;
          if (sw.progress >= 1) { sw.active = false; sw.mesh.material.opacity = 0; }
          else { const s = 1 + sw.progress * 15; sw.mesh.scale.set(s, s, 1); sw.mesh.material.opacity = (1 - sw.progress) * 0.65; }
        }
        this.camera.position.set(
          Math.sin(this.currentYaw) * Math.cos(this.currentPitch) * this.currentZoom,
          Math.sin(this.currentPitch) * this.currentZoom,
          Math.cos(this.currentYaw) * Math.cos(this.currentPitch) * this.currentZoom
        );
        this.camera.lookAt(0, 0, 0);
        this.renderer.render(this.scene, this.camera);
      }

      if (this.hudCtx) {
        const ctx = this.hudCtx;
        ctx.clearRect(0, 0, this.W, this.H);
        this.drawPerspectiveGrid(ctx);
        if (!this.useWebGL) {
          for (const p of this.fallbackParticles) {
            p.a += dt * (14 / (p.r + 20)) * reg.spinSpeed;
            const x = Math.cos(p.a) * p.r;
            const z = Math.sin(p.a) * p.r;
            const persp = 420 / (420 + z);
            ctx.fillStyle = p.color;
            ctx.globalAlpha = 0.75 * persp;
            ctx.beginPath();
            ctx.arc(this.CX + x * persp, this.CY + 12 + (p.y + z * 0.3) * persp, p.size * persp, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        this.drawRadialTelemetryArc(ctx, time);
        this.drawBezierStrandsAndPackets(ctx, dt);
        this.drawOrbitingAgents(ctx, dt);
        this.drawConvictionCore(ctx, time);
        this.drawDecisionLadder();
      }

      this.rafId = requestAnimationFrame(animate);
    };
    this.rafId = requestAnimationFrame(animate);
  }

  pause() {
    this.paused = true;
    if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
  }

  resume() {
    if (!this.mounted) return;
    this.paused = false;
    this.handleResize();
    this.startLoop();
  }

  drawPerspectiveGrid(ctx) {
    ctx.save();
    const horizonY = this.H * 0.72;
    ctx.strokeStyle = 'rgba(30, 44, 68, 0.24)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 8; i++) {
      const y = horizonY + Math.pow(i / 7, 1.8) * (this.H - horizonY);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.W, y); ctx.stroke();
    }
    for (let i = -8; i <= 8; i++) {
      ctx.beginPath(); ctx.moveTo(this.CX + i * 32, horizonY); ctx.lineTo(this.CX + i * 195, this.H + 20); ctx.stroke();
    }
    ctx.restore();
  }

  drawRadialTelemetryArc(ctx, time) {
    const arcR = Math.min(this.W * 0.22, this.H * 0.34, 245);
    const startA = -Math.PI * 0.5 - (120 * Math.PI / 180);
    const endA = -Math.PI * 0.5 + (120 * Math.PI / 180);
    const reg = REGIMES[this.currentMode];
    ctx.save();
    ctx.translate(this.CX, this.CY + 12);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, arcR, startA, endA); ctx.stroke();
    ctx.strokeStyle = 'rgba(139, 149, 165, 0.12)';
    ctx.beginPath(); ctx.arc(0, 0, arcR + 12, startA, endA); ctx.stroke();

    const totalTicks = 48;
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= totalTicks; i++) {
      const f = i / totalTicks;
      const a = startA + f * (endA - startA);
      const isMajor = i % 6 === 0;
      const cos = Math.cos(a), sin = Math.sin(a);
      ctx.strokeStyle = isMajor ? 'rgba(56, 189, 248, 0.55)' : 'rgba(139, 149, 165, 0.22)';
      ctx.lineWidth = isMajor ? 1.3 : 1;
      ctx.beginPath(); ctx.moveTo(cos * (arcR - (isMajor ? 10 : 5)), sin * (arcR - (isMajor ? 10 : 5))); ctx.lineTo(cos * arcR, sin * arcR); ctx.stroke();

      const barEnergy = (0.35 + 0.65 * Math.abs(Math.sin(time * 2.4 + i * 0.42))) * (1 + this.pulseEnergy * 0.9);
      const barLen = 4 + barEnergy * (isMajor ? 16 : 9);
      ctx.strokeStyle = i % 4 === 0 ? reg.color + '88' : 'rgba(56, 189, 248, 0.28)';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(cos * (arcR + 2), sin * (arcR + 2)); ctx.lineTo(cos * (arcR + 2 + barLen), sin * (arcR + 2 + barLen)); ctx.stroke();

      if (isMajor) {
        const deg = Math.round((f * 240) - 120);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
        ctx.fillText(deg === 0 ? '0°' : (deg > 0 ? `+${deg}°` : `${deg}°`), cos * (arcR - 22), sin * (arcR - 22));
      }
    }
    const scanCenter = startA + ((Math.sin(time * 0.85) * 0.5 + 0.5) * (endA - startA));
    ctx.strokeStyle = reg.color;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, arcR, Math.max(startA, scanCenter - 0.28), Math.min(endA, scanCenter + 0.28));
    ctx.stroke();
    ctx.restore();
  }

  cubicPoint(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    return {
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
    };
  }

  spawnVetoSparks(x, y) {
    let count = 0;
    for (let i = 0; i < this.sparks.length && count < 6; i++) {
      if (!this.sparks[i].active) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 1.8 + Math.random() * 3.8;
        this.sparks[i].active = true; this.sparks[i].x = x; this.sparks[i].y = y;
        this.sparks[i].vx = Math.cos(ang) * spd; this.sparks[i].vy = Math.sin(ang) * spd;
        this.sparks[i].life = 1.0;
        count++;
      }
    }
  }

  drawBezierStrandsAndPackets(ctx, dt) {
    if (this.W <= 820 || this.leftAnchors.length < 6 || this.rightAnchors.length < 6) return;
    const reg = REGIMES[this.currentMode];
    const centerTarget = { x: this.CX, y: this.CY + 12 };
    const leftCurves = [];
    for (let i = 0; i < 6; i++) {
      const p0 = this.leftAnchors[i];
      const p3 = { x: centerTarget.x - 36, y: centerTarget.y + (i - 2.5) * 14 };
      const p1 = { x: p0.x + (p3.x - p0.x) * 0.42, y: p0.y };
      const p2 = { x: p0.x + (p3.x - p0.x) * 0.62, y: p3.y + (i - 2.5) * 18 };
      const col = this.leftSignals[i]?.color || '#38BDF8';
      leftCurves.push({ p0, p1, p2, p3, color: col });
      ctx.strokeStyle = col + '38'; ctx.lineWidth = 1.25;
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y); ctx.stroke();
    }
    const rightCurves = [];
    for (let i = 0; i < 6; i++) {
      const p0 = { x: centerTarget.x + 36, y: centerTarget.y + (i - 2.5) * 14 };
      const p3 = this.rightAnchors[i];
      const p1 = { x: p0.x + (p3.x - p0.x) * 0.38, y: p0.y + (i - 2.5) * 18 };
      const p2 = { x: p0.x + (p3.x - p0.x) * 0.58, y: p3.y };
      const col = this.rightDecisions[i]?.color || '#F59E0B';
      rightCurves.push({ p0, p1, p2, p3, color: col });
      ctx.strokeStyle = col + '38'; ctx.lineWidth = 1.25;
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y); ctx.stroke();
    }

    const spdMult = reg.packetSpeed * (1 + this.pulseEnergy * 1.1);
    for (const pkt of this.packets) {
      const curve = pkt.side === 0 ? leftCurves[pkt.idx] : rightCurves[pkt.idx];
      if (!curve) continue;
      if (reg.vetoActive && pkt.side === 0 && pkt.t > 0.86) {
        const hitPt = this.cubicPoint(curve.p0, curve.p1, curve.p2, curve.p3, 0.86);
        this.spawnVetoSparks(hitPt.x, hitPt.y);
        this.vetoFlash = 1.0;
        pkt.t = 0.0;
        continue;
      }
      pkt.t += dt * pkt.speed * spdMult;
      if (pkt.t > 1) pkt.t -= 1;
      const alphaMult = (reg.vetoActive && pkt.side === 1) ? 0.18 : 1.0;
      for (let tail = 5; tail >= 1; tail--) {
        const pt = this.cubicPoint(curve.p0, curve.p1, curve.p2, curve.p3, Math.max(0, pkt.t - tail * 0.018));
        ctx.fillStyle = curve.color;
        ctx.globalAlpha = (0.55 - tail * 0.09) * alphaMult;
        ctx.beginPath(); ctx.arc(pt.x, pt.y, 2.5 - tail * 0.32, 0, Math.PI * 2); ctx.fill();
      }
      const head = this.cubicPoint(curve.p0, curve.p1, curve.p2, curve.p3, pkt.t);
      ctx.globalAlpha = 0.95 * alphaMult;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(head.x, head.y, 2.4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1.0;

    for (const s of this.sparks) {
      if (!s.active) continue;
      s.x += s.vx; s.y += s.vy; s.life -= dt * 2.4;
      if (s.life <= 0) { s.active = false; continue; }
      ctx.fillStyle = '#F59E0B';
      ctx.globalAlpha = s.life;
      ctx.beginPath(); ctx.arc(s.x, s.y, 1.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1.0;
  }

  drawOrbitingAgents(ctx, dt) {
    const reg = REGIMES[this.currentMode];
    const centerY = this.CY + 12;
    const cosY = Math.cos(this.currentYaw * 0.45);
    const sinY = Math.sin(this.currentYaw * 0.45);
    for (const ag of this.agents) {
      ag.angle += dt * ag.speed * reg.spinSpeed;
      const ox = Math.cos(ag.angle) * ag.radius;
      const oz = Math.sin(ag.angle) * ag.radius;
      const oy = Math.sin(ag.angle) * ag.radius * Math.sin(ag.tiltX);
      const rx = ox * cosY - oz * sinY;
      const rz = ox * sinY + oz * cosY;
      const persp = 540 / (540 + rz);
      ag.sx = this.CX + rx * persp;
      ag.sy = centerY + (oy + rz * 0.22) * persp;
      ag.sz = rz;
      ag.scale = persp;
      ag.alpha = Math.max(0.28, Math.min(1.0, (persp - 0.55) * 1.45));
    }
    const sorted = this.agents.slice().sort((a, b) => b.sz - a.sz);
    ctx.font = '600 8.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    for (const ag of sorted) {
      const isHover = this.hoveredAgent === ag;
      ctx.save();
      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = isHover ? ag.color : `rgba(100, 116, 139, ${ag.alpha * 0.28})`;
      ctx.lineWidth = isHover ? 1.2 : 0.8;
      ctx.beginPath(); ctx.moveTo(this.CX, centerY); ctx.lineTo(ag.sx, ag.sy); ctx.stroke();
      ctx.restore();

      const r = (isHover ? 7.5 : 5.2) * ag.scale;
      ctx.fillStyle = '#05070B';
      ctx.strokeStyle = ag.color;
      ctx.globalAlpha = isHover ? 1 : ag.alpha;
      ctx.lineWidth = isHover ? 2.2 : 1.5;
      ctx.beginPath(); ctx.arc(ag.sx, ag.sy, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(ag.sx, ag.sy, 1.5 * ag.scale, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = isHover ? '#FFFFFF' : `rgba(203, 213, 225, ${ag.alpha * 0.9})`;
      ctx.fillText(ag.name, ag.sx, ag.sy - r - 6);
    }
    ctx.globalAlpha = 1.0;
  }

  drawConvictionCore(ctx, time) {
    const reg = REGIMES[this.currentMode];
    ctx.save();
    ctx.translate(this.CX, this.CY + 12);
    if (reg.vetoActive) {
      const hexR = 46 + Math.sin(time * 8) * 2.5;
      ctx.strokeStyle = `rgba(245, 158, 11, ${0.55 + this.vetoFlash * 0.45})`;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3 - Math.PI / 6;
        if (i === 0) ctx.moveTo(Math.cos(a) * hexR, Math.sin(a) * hexR);
        else ctx.lineTo(Math.cos(a) * hexR, Math.sin(a) * hexR);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    const dSize = 36 + this.pulseEnergy * 5;
    ctx.save();
    ctx.rotate(Math.PI / 4 + Math.sin(time * 0.5) * 0.06);
    ctx.strokeStyle = reg.color + 'AA'; ctx.lineWidth = 1.4;
    ctx.strokeRect(-dSize * 0.72, -dSize * 0.72, dSize * 1.44, dSize * 1.44);
    ctx.strokeStyle = reg.secondary + '55'; ctx.lineWidth = 1;
    ctx.strokeRect(-dSize * 0.88, -dSize * 0.88, dSize * 1.76, dSize * 1.76);
    ctx.restore();

    ctx.fillStyle = 'rgba(5, 7, 11, 0.92)';
    ctx.strokeStyle = reg.color;
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(0, 0, 23, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 17px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.round(this.displayScore).toString(), 0, 1);
    ctx.restore();
  }

  unmount() {
    this.pause();
    this.mounted = false;
    clearTimeout(this.resizeDebounce);
    this.resizeObserver?.disconnect();
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mouseup', this._onMouseUp);
    window.removeEventListener('aether-brain-pulse', this._onPulse);
    document.removeEventListener('visibilitychange', this._onVis);
    this.renderer?.dispose();
    this.renderer = null;
    if (this.container) this.container.innerHTML = '';
  }
}

export const BrainVortex = new BrainVortexEngine();
