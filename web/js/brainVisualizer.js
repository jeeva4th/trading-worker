/**
 * AetherQuant Spatial 3D Neural Decision Topology (60 FPS)
 * - True 3D spatial depth: 2,400-particle geodesic core + 3 tilted 3D gyroscope rings + inner polyhedron + depth-of-field fade
 * - Additive ('lighter') comet-tail electron flux along double-curved S-wave Bezier strands
 * - Inertial 3D camera (drag with momentum + subtle mouse parallax + scroll zoom)
 * - Left 6 area-shaded Sparkline Cards with [MOM]/[FLOW]/[VWAP]/[VOL]/[RSI]/[RISK] tags
 * - Right Decision Ladder + 6 sleek 0-100 Score Rows (Green=BUY, Red=SELL, Amber=WAIT)
 * - Zero-GC Object Pool (320 particles) + offscreen glow sprites + visibility pause
 */

const NODE_DEFS = [
  { id: 'FEED_EXCHANGE', label: 'MOM', fullLabel: 'MOMENTUM', layer: 0, role: 'Sensory Input' },
  { id: 'FEED_ORDERFLOW', label: 'FLOW', fullLabel: 'ORDER FLOW', layer: 0, role: 'Sensory Input' },
  { id: 'FEED_MACRO', label: 'VWAP', fullLabel: 'VWAP INTEL', layer: 0, role: 'Sensory Input' },
  { id: 'FEED_INDIA', label: 'VOL', fullLabel: 'VOLATILITY', layer: 0, role: 'Sensory Input' },
  { id: 'AGENT_VOLATILITY', label: 'RSI', fullLabel: 'RSI INTEL', layer: 0, role: 'Sensory Input' },
  { id: 'RISK_SHIELD', label: 'RISK', fullLabel: 'RISK INTEL', layer: 0, role: 'Hard Veto Firewall' },

  { id: 'AGENT_TREND', label: 'TREND', layer: 1, role: 'Quant Agent' },
  { id: 'AGENT_LIQUIDITY', label: 'LIQUIDITY', layer: 1, role: 'Quant Agent' },
  { id: 'AGENT_ICT', label: 'ICT / FVG', layer: 1, role: 'Quant Agent' },
  { id: 'AGENT_VWAP_EMA', label: 'VWAP / EMA', layer: 1, role: 'Quant Agent' },
  { id: 'AGENT_STRUCTURE', label: 'STRUCTURE', layer: 1, role: 'Quant Agent' },
  { id: 'AGENT_FUNDAMENTAL', label: 'MACRO', layer: 1, role: 'Quant Agent' },
  { id: 'AGENT_MTF', label: 'MTF BIAS', layer: 1, role: 'Quant Agent' },
  { id: 'SUPERBRAIN', label: 'SUPERBRAIN', layer: 1, role: 'Ensemble' },
  { id: 'ML_GATE', label: 'ML GATE', layer: 1, role: 'Conformal + HMM' },

  { id: 'COUNCIL_DEBATE', label: 'COUNCIL', layer: 2, role: 'Deliberation Core' },
  { id: 'EXECUTION_CORE', label: 'EXECUTION', layer: 4, role: 'Motor Output' }
];

const SYNAPSE_EDGES = [
  ['FEED_EXCHANGE', 'AGENT_TREND'],
  ['FEED_ORDERFLOW', 'AGENT_LIQUIDITY'],
  ['FEED_ORDERFLOW', 'AGENT_ICT'],
  ['FEED_MACRO', 'AGENT_VWAP_EMA'],
  ['FEED_INDIA', 'AGENT_STRUCTURE'],
  ['AGENT_VOLATILITY', 'AGENT_MTF'],
  ['RISK_SHIELD', 'ML_GATE'],
  ['AGENT_TREND', 'COUNCIL_DEBATE'],
  ['AGENT_LIQUIDITY', 'COUNCIL_DEBATE'],
  ['AGENT_ICT', 'COUNCIL_DEBATE'],
  ['AGENT_VWAP_EMA', 'COUNCIL_DEBATE'],
  ['AGENT_STRUCTURE', 'COUNCIL_DEBATE'],
  ['AGENT_FUNDAMENTAL', 'COUNCIL_DEBATE'],
  ['AGENT_MTF', 'COUNCIL_DEBATE'],
  ['SUPERBRAIN', 'COUNCIL_DEBATE'],
  ['ML_GATE', 'COUNCIL_DEBATE'],
  ['COUNCIL_DEBATE', 'EXECUTION_CORE']
];

const LEFT_CARDS_DEFAULT = [
  { id: 'MOMENTUM', tag: 'MOM', label: 'MOMENTUM', nodeId: 'FEED_EXCHANGE', valueText: '+3.0', color: '#38BDF8', history: [42, 46, 44, 52, 49, 55, 52, 58, 61, 59, 64, 62] },
  { id: 'ORDERFLOW', tag: 'FLOW', label: 'ORDER FLOW', nodeId: 'FEED_ORDERFLOW', valueText: '+7.6%', color: '#0ECB81', history: [48, 52, 56, 54, 60, 63, 66, 68, 71, 69, 74, 76] },
  { id: 'VWAP', tag: 'VWAP', label: 'VWAP INTEL', nodeId: 'FEED_MACRO', valueText: '+0.40%', color: '#0ECB81', history: [46, 48, 51, 50, 54, 56, 55, 58, 60, 59, 62, 61] },
  { id: 'VOLATILITY', tag: 'VOL', label: 'VOLATILITY', nodeId: 'FEED_INDIA', valueText: 'NORM', color: '#A855F7', history: [38, 41, 44, 42, 43, 46, 48, 45, 47, 46, 49, 48] },
  { id: 'RSI', tag: 'RSI', label: 'RSI INTEL', nodeId: 'AGENT_VOLATILITY', valueText: '54.2', color: '#F6465D', history: [54, 52, 49, 51, 55, 53, 56, 53, 51, 52, 54, 54] },
  { id: 'RISK', tag: 'RISK', label: 'RISK INTEL', nodeId: 'RISK_SHIELD', valueText: '0.5% · 2.2R', color: '#38BDF8', history: [60, 61, 62, 61, 64, 65, 64, 66, 65, 67, 68, 68] }
];

const RIGHT_BLOCKS_DEFAULT = [
  { id: 'MOM', title: 'MOMENTUM', side: 'WAIT', score: 54, reason: 'Awaiting impulse break' },
  { id: 'LIQ', title: 'LIQUIDITY', side: 'BUY', score: 75, reason: 'Order-flow buying (+7.6%)' },
  { id: 'STR', title: 'MARKET STRUCTURE', side: 'WAIT', score: 62, reason: 'Monitoring BOS / CHoCH' },
  { id: 'VWP', title: 'VWAP', side: 'WAIT', score: 58, reason: 'Above session VWAP' },
  { id: 'FLW', title: 'ORDER FLOW', side: 'BUY', score: 71, reason: 'CVD delta +11% · Vol Z 2.1' },
  { id: 'RSK', title: 'RISK MANAGEMENT', side: 'BUY', score: 80, reason: 'Clear (0.50% risk, >=2.2R)' }
];

const COLORS = {
  bg: '#06080B',
  panel: '#0D1117',
  border: '#1B222D',
  grid: '#10151D',
  synapseRest: '#18202C',
  ice: '#38BDF8',
  slate: '#64748B',
  bull: '#0ECB81',
  bear: '#F6465D',
  amber: '#F0B90B',
  purple: '#A855F7',
  text: '#E6EDF3',
  muted: '#7D8796'
};

const POOL_SIZE = 320;
const SHELL_COUNT = 2400;

function makeGlowSprite(hex) {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(16, 16, 0.5, 16, 16, 15);
  grad.addColorStop(0, '#FFFFFF');
  grad.addColorStop(0.22, hex);
  grad.addColorStop(0.55, hex + '66');
  grad.addColorStop(1, hex + '00');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  return c;
}

export class BrainNeuralVisualizer {
  constructor(canvasEl, options = {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl?.getContext('2d') || null;
    this.onSelectNode = options.onSelectNode || null;
    this.onStatsUpdate = options.onStatsUpdate || null;

    this.layoutMode = '3d';
    this.active = false;
    this.rafId = null;
    this.width = 1080;
    this.height = 560;
    this.dpr = 1;

    // Inertial 3D Camera
    this.yaw = 0.5;
    this.pitch = 0.22;
    this.yawVel = 0;
    this.pitchVel = 0;
    this.parallaxX = 0;
    this.parallaxY = 0;
    this.zoom = 1.04;
    this.autoRotate = true;
    this.dragging = false;
    this.lastMouseX = 0;
    this.lastMouseY = 0;

    this.hoveredNodeId = null;
    this.selectedNodeId = null;

    this.bullForce = 56;
    this.bearForce = 44;
    this.consensusScore = 80;
    this.activeRegime = 'STANDBY';
    this.councilLatencyMs = 0;
    this.signalTimestamps = [];
    this.vetoLabel = '';
    this.vetoAlpha = 0;
    this.shockwaveRadius = 0;
    this.shockwaveAlpha = 0;

    this.leftCards = LEFT_CARDS_DEFAULT.map(c => ({ ...c, history: [...c.history] }));
    this.rightBlocks = RIGHT_BLOCKS_DEFAULT.map(b => ({ ...b }));
    this.ladderBins = [18, 28, 40, 54, 68, 86, 76, 62, 46, 32];

    // 2,400 3D Shell Particles
    this.shellX = new Float32Array(SHELL_COUNT);
    this.shellY = new Float32Array(SHELL_COUNT);
    this.shellZ = new Float32Array(SHELL_COUNT);
    this.shellLayer = new Uint8Array(SHELL_COUNT);
    this.shellPhase = new Float32Array(SHELL_COUNT);
    this.init3DShellParticles();

    // Inner Geodesic Polyhedron
    this.polyVerts = [
      [0, -64, 0], [0, 64, 0], [64, 0, 0], [-64, 0, 0], [0, 0, 64], [0, 0, -64],
      [42, 42, 42], [-42, 42, 42], [42, -42, 42], [-42, -42, 42],
      [42, 42, -42], [-42, 42, -42], [42, -42, -42], [-42, -42, -42]
    ];
    this.polyEdges = [
      [0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5],
      [2, 4], [4, 3], [3, 5], [5, 2],
      [6, 7], [7, 9], [9, 8], [8, 6], [10, 11], [11, 13], [13, 12], [12, 10],
      [6, 10], [7, 11], [8, 12], [9, 13]
    ];

    this.nodes = new Map();
    for (const def of NODE_DEFS) {
      this.nodes.set(def.id, {
        ...def,
        ox: 0, oy: 0, oz: 0,
        x: 0, y: 0, z: 0, pScale: 1,
        scale: 1, scaleVel: 0,
        ringAlpha: 0,
        color: COLORS.ice,
        lastWeight: 0.5,
        lastConfidence: 0,
        avgLatencyMs: 0,
        outputs: []
      });
    }

    // 320-slot Signal Packet Pool with comet tail history
    this.pool = Array.from({ length: POOL_SIZE }, () => ({
      active: false,
      x0: 0, y0: 0, cx1: 0, cy1: 0, cx2: 0, cy2: 0, x1: 0, y1: 0,
      srcId: '',
      dstId: '',
      useCoords: false,
      t: 0,
      speed: 0.018,
      weight: 0.5,
      color: COLORS.ice,
      spriteKey: 'ice',
      deflect: false
    }));
    this.poolCursor = 0;

    this.sprites = {
      ice: makeGlowSprite(COLORS.ice),
      bull: makeGlowSprite(COLORS.bull),
      bear: makeGlowSprite(COLORS.bear),
      amber: makeGlowSprite(COLORS.amber),
      purple: makeGlowSprite(COLORS.purple)
    };

    this.replayTimers = [];
    this.ambientTimer = 0;
    this.resizeObserver = null;
    this.resizeTimer = null;

    this.assign3DNodeCoords();
    this.bindEvents();
    this.resize();
  }

  init3DShellParticles() {
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < SHELL_COUNT; i++) {
      this.shellPhase[i] = (i * 0.137) % (Math.PI * 2);
      if (i < 1450) {
        // Outer geodesic neural shell with organic cluster density
        const y = 1 - (i / 1449) * 2;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        const theta = goldenAngle * i;
        const rad = 160 + Math.sin(i * 0.3) * 10;
        this.shellX[i] = Math.cos(theta) * r * rad;
        this.shellY[i] = y * rad * 0.90;
        this.shellZ[i] = Math.sin(theta) * r * rad;
        this.shellLayer[i] = 2;
      } else if (i < 2050) {
        // Tilted equatorial torus ring
        const u = ((i - 1450) / 600) * Math.PI * 2;
        const v = ((i * 23) % 100) / 100 * Math.PI * 2;
        const R = 122;
        const r = 18;
        this.shellX[i] = (R + r * Math.cos(v)) * Math.cos(u);
        this.shellY[i] = r * Math.sin(v) * 1.5;
        this.shellZ[i] = (R + r * Math.cos(v)) * Math.sin(u);
        this.shellLayer[i] = 1;
      } else {
        // Inner core energy helix
        const u = ((i - 2050) / (SHELL_COUNT - 2050)) * Math.PI * 4;
        const rad = 76 + (i % 6) * 4;
        this.shellX[i] = Math.cos(u) * rad;
        this.shellY[i] = Math.sin(u * 2.5) * 32;
        this.shellZ[i] = Math.sin(u) * rad;
        this.shellLayer[i] = 0;
      }
    }
  }

  assign3DNodeCoords() {
    const agents = [];
    for (const n of this.nodes.values()) if (n.layer === 1) agents.push(n);
    for (let i = 0; i < agents.length; i++) {
      const ang = (i / agents.length) * Math.PI * 2;
      const rad = 142;
      agents[i].ox = Math.cos(ang) * rad;
      agents[i].oy = Math.sin(ang * 2) * 38;
      agents[i].oz = Math.sin(ang) * rad;
    }
    const core = this.nodes.get('COUNCIL_DEBATE');
    if (core) { core.ox = 0; core.oy = 0; core.oz = 0; }
  }

  bindEvents() {
    if (!this.canvas) return;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => this.resize(), 40);
      });
      this.resizeObserver.observe(this.canvas.parentElement || this.canvas);
    }

    this.canvas.addEventListener('mousedown', e => {
      this.dragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });

    window.addEventListener('mousemove', e => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (mx >= 0 && mx <= this.width && my >= 0 && my <= this.height) {
        this.parallaxX = ((mx / this.width) - 0.5) * 0.14;
        this.parallaxY = ((my / this.height) - 0.5) * 0.10;
      }

      if (this.dragging && this.layoutMode === '3d') {
        const dx = e.clientX - this.lastMouseX;
        const dy = e.clientY - this.lastMouseY;
        this.yawVel = dx * 0.008;
        this.pitchVel = dy * 0.008;
        this.yaw += this.yawVel;
        this.pitch = Math.max(-1.1, Math.min(1.1, this.pitch + this.pitchVel));
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      }

      let hit = null;
      for (const n of this.nodes.values()) {
        const dx = mx - n.x;
        const dy = my - n.y;
        if (dx * dx + dy * dy <= 24 * 24) {
          hit = n.id;
          break;
        }
      }
      this.hoveredNodeId = hit;
      this.canvas.style.cursor = this.dragging ? 'grabbing' : hit ? 'pointer' : (this.layoutMode === '3d' ? 'grab' : 'default');
    });

    window.addEventListener('mouseup', () => { this.dragging = false; });

    this.canvas.addEventListener('wheel', e => {
      if (this.layoutMode !== '3d') return;
      e.preventDefault();
      this.zoom = Math.max(0.68, Math.min(1.65, this.zoom - e.deltaY * 0.0008));
    }, { passive: false });

    this.canvas.addEventListener('click', () => {
      if (this.hoveredNodeId) {
        this.selectedNodeId = this.hoveredNodeId;
        const node = this.nodes.get(this.selectedNodeId);
        if (node && this.onSelectNode) this.onSelectNode(node);
      }
    });

    this._onVis = () => {
      if (document.visibilityState === 'hidden') this.stopLoop();
      else if (this.active) this.startLoop();
    };
    document.addEventListener('visibilitychange', this._onVis);
  }

  setLayoutMode(mode) {
    this.layoutMode = mode === 'pipeline' ? 'pipeline' : '3d';
    if (this.layoutMode === 'pipeline') this.computePipelineLayout();
  }

  setActive(isActive) {
    this.active = Boolean(isActive);
    if (this.active && document.visibilityState !== 'hidden') {
      this.resize();
      this.startLoop();
    } else {
      this.stopLoop();
    }
  }

  resize() {
    if (!this.canvas || !this.ctx) return;
    const parent = this.canvas.parentElement;
    const w = Math.max(520, Math.floor(parent?.clientWidth || this.canvas.clientWidth || 1080));
    const h = Math.max(460, Math.floor(parent?.clientHeight || this.canvas.clientHeight || 560));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.canvas.width = Math.floor(w * this.dpr);
    this.canvas.height = Math.floor(h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.layoutMode === 'pipeline') this.computePipelineLayout();
  }

  computePipelineLayout() {
    const w = this.width;
    const h = this.height;
    const layers = [[], [], [], [], []];
    for (const n of this.nodes.values()) layers[n.layer].push(n);
    const colXs = [w * 0.14, w * 0.36, w * 0.56, w * 0.72, w * 0.85];
    for (let l = 0; l < layers.length; l++) {
      const list = layers[l];
      const padY = l === 1 ? 34 : 60;
      const usableH = Math.max(120, h - padY * 2);
      for (let i = 0; i < list.length; i++) {
        list[i].x = colXs[l];
        list[i].y = list.length === 1 ? h * 0.5 : padY + (i / (list.length - 1)) * usableH;
        list[i].z = 0;
        list[i].pScale = 1;
      }
    }
  }

  project3D(ox, oy, oz) {
    const yaw = this.yaw + this.parallaxX;
    const pitch = this.pitch + this.parallaxY;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const x1 = ox * cy - oz * sy;
    const z1 = ox * sy + oz * cy;
    const y2 = oy * cp - z1 * sp;
    const z2 = oy * sp + z1 * cp;

    const fov = 560 * this.zoom;
    const dist = 485;
    const scale = fov / Math.max(120, dist + z2);
    return {
      x: this.width * 0.49 + x1 * scale,
      y: this.height * 0.52 + y2 * scale,
      z: z2,
      scale
    };
  }

  update3DProjections() {
    const h = this.height;
    const inputs = [];
    for (const n of this.nodes.values()) if (n.layer === 0) inputs.push(n);
    for (let i = 0; i < inputs.length; i++) {
      inputs[i].x = 186;
      inputs[i].y = 58 + i * ((h - 92) / Math.max(1, inputs.length - 1));
      inputs[i].z = 0;
      inputs[i].pScale = 1;
    }

    for (const n of this.nodes.values()) {
      if (n.layer === 0) continue;
      if (n.id === 'EXECUTION_CORE') {
        n.x = this.width - 248;
        n.y = h * 0.52;
        n.z = 0;
        n.pScale = 1;
        continue;
      }
      const p = this.project3D(n.ox, n.oy, n.oz);
      n.x = p.x;
      n.y = p.y;
      n.z = p.z;
      n.pScale = p.scale;
    }
  }

  spawnStrandPacket(x0, y0, x1, y1, color, spriteKey, weight = 0.6, speed = 0.015, deflect = false) {
    const p = this.pool[this.poolCursor];
    this.poolCursor = (this.poolCursor + 1) % POOL_SIZE;
    p.active = true;
    p.useCoords = true;
    p.x0 = x0; p.y0 = y0;
    p.x1 = x1; p.y1 = y1;
    const dx = (x1 - x0) * 0.48;
    p.cx1 = x0 + dx; p.cy1 = y0;
    p.cx2 = x1 - dx; p.cy2 = y1;
    p.t = 0;
    p.speed = speed;
    p.weight = weight;
    p.color = color;
    p.spriteKey = spriteKey;
    p.deflect = deflect;
  }

  ingestPulse(pulse) {
    if (!pulse) return;
    const now = Date.now();
    this.signalTimestamps.push(now);
    const cutoff = now - 60_000;
    while (this.signalTimestamps.length > 0 && this.signalTimestamps[0] < cutoff) {
      this.signalTimestamps.shift();
    }
    if (pulse.latencyMs > 0) this.councilLatencyMs = pulse.latencyMs;

    const src = this.nodes.get(pulse.sourceNode);
    const dst = this.nodes.get(pulse.targetNode);
    if (!src || !dst) return;

    let color = COLORS.ice;
    let spriteKey = 'ice';
    let side = 'WAIT';
    let deflect = false;

    if (pulse.signalType === 'CONSENSUS_LONG' || pulse.signalType === 'ORDER_FIRED') {
      color = COLORS.bull;
      spriteKey = 'bull';
      side = 'BUY';
      this.bullForce = Math.max(55, pulse.confidence);
      this.bearForce = 100 - this.bullForce;
      this.consensusScore = pulse.confidence;
    } else if (pulse.signalType === 'CONSENSUS_SHORT') {
      color = COLORS.bear;
      spriteKey = 'bear';
      side = 'SELL';
      this.bearForce = Math.max(55, pulse.confidence);
      this.bullForce = 100 - this.bearForce;
      this.consensusScore = pulse.confidence;
    } else if (pulse.signalType === 'RISK_VETO') {
      color = COLORS.amber;
      spriteKey = 'amber';
      side = 'WAIT';
      deflect = true;
      this.vetoLabel = pulse.reason || 'RISK VETO';
      this.vetoAlpha = 1.0;
      this.shockwaveRadius = 14;
      this.shockwaveAlpha = 1.0;
    } else if (pulse.signalType === 'AGENT_VOTE') {
      const rLow = (pulse.reason || '').toLowerCase();
      if (rLow.includes('buy') || rLow.includes('bull')) {
        color = COLORS.bull;
        spriteKey = 'bull';
        side = 'BUY';
      } else if (rLow.includes('sell') || rLow.includes('bear')) {
        color = COLORS.bear;
        spriteKey = 'bear';
        side = 'SELL';
      }
    }

    src.scaleVel += 0.16;
    src.ringAlpha = 1.0;
    src.color = color;
    src.lastWeight = pulse.weight;
    src.lastConfidence = pulse.confidence;
    src.avgLatencyMs = src.avgLatencyMs > 0 ? src.avgLatencyMs * 0.7 + pulse.latencyMs * 0.3 : pulse.latencyMs;
    src.outputs.unshift({ timestamp: pulse.timestamp, symbol: pulse.symbol, signalType: pulse.signalType, confidence: pulse.confidence, reason: pulse.reason });
    if (src.outputs.length > 5) src.outputs.pop();

    dst.scaleVel += 0.14;
    dst.ringAlpha = 0.9;

    for (const card of this.leftCards) {
      if (card.nodeId === pulse.sourceNode || (pulse.signalType === 'DATA_INGEST' && card.id === 'MOMENTUM')) {
        card.history.push(Math.max(10, Math.min(95, pulse.confidence)));
        if (card.history.length > 14) card.history.shift();
        card.valueText = `${pulse.confidence}%`;
        card.color = color;
      }
    }

    const blockMap = {
      AGENT_TREND: 0,
      AGENT_LIQUIDITY: 1,
      AGENT_STRUCTURE: 2,
      AGENT_VWAP_EMA: 3,
      FEED_ORDERFLOW: 4,
      RISK_SHIELD: 5,
      COUNCIL_DEBATE: 0
    };
    const bIdx = blockMap[pulse.sourceNode];
    if (bIdx !== undefined && this.rightBlocks[bIdx]) {
      this.rightBlocks[bIdx].score = Math.round(pulse.confidence);
      this.rightBlocks[bIdx].side = side;
      this.rightBlocks[bIdx].reason = pulse.reason;
    }

    const binIdx = Math.min(this.ladderBins.length - 1, Math.floor((pulse.confidence / 101) * this.ladderBins.length));
    this.ladderBins[binIdx] = Math.min(95, this.ladderBins[binIdx] + 10);

    const p = this.pool[this.poolCursor];
    this.poolCursor = (this.poolCursor + 1) % POOL_SIZE;
    p.active = true;
    p.useCoords = false;
    p.srcId = src.id;
    p.dstId = dst.id;
    p.t = 0;
    p.speed = Math.max(0.016, Math.min(0.052, 0.042 - (pulse.latencyMs || 1) * 0.0005));
    p.weight = pulse.weight || 0.5;
    p.color = color;
    p.spriteKey = spriteKey;
    p.deflect = deflect;

    if (this.selectedNodeId === src.id && this.onSelectNode) {
      this.onSelectNode(src);
    }
    this.emitHudStats();
  }

  replayCycle(cycle, speedMult = 1) {
    for (const tid of this.replayTimers) clearTimeout(tid);
    this.replayTimers = [];
    if (!cycle || !Array.isArray(cycle.pulses)) return;
    this.activeRegime = cycle.regime || 'REPLAY';
    this.bullForce = cycle.bullForce ?? 50;
    this.bearForce = cycle.bearForce ?? 50;
    this.consensusScore = Math.max(this.bullForce, this.bearForce);
    const stepMs = Math.round(180 / Math.max(0.25, speedMult));
    cycle.pulses.forEach((pulse, idx) => {
      const tid = setTimeout(() => this.ingestPulse(pulse), idx * stepMs);
      this.replayTimers.push(tid);
    });
  }

  emitHudStats() {
    if (!this.onStatsUpdate) return;
    this.onStatsUpdate({
      regime: this.activeRegime,
      bullForce: this.bullForce,
      bearForce: this.bearForce,
      latencyMs: this.councilLatencyMs,
      signalRatePerMin: this.signalTimestamps.length
    });
  }

  startLoop() {
    if (this.rafId !== null) return;
    let lastTs = performance.now();
    const tick = now => {
      if (!this.active || document.visibilityState === 'hidden') {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      this.updatePhysics(dt);
      this.render(now);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  updatePhysics(dt) {
    if (this.layoutMode === '3d') {
      if (!this.dragging) {
        this.yaw += this.yawVel + (this.autoRotate ? dt * 0.24 : 0);
        this.pitch = Math.max(-1.1, Math.min(1.1, this.pitch + this.pitchVel));
        this.yawVel *= 0.92;
        this.pitchVel *= 0.92;
      }
    }

    // Continuous Spatial Electron Flux along all 6 Left -> Core -> 6 Right strands
    this.ambientTimer += dt;
    if (this.layoutMode === '3d' && this.ambientTimer > 0.14) {
      this.ambientTimer = 0;
      const core = this.nodes.get('COUNCIL_DEBATE');
      if (core) {
        const idx = Math.floor(Math.random() * 6);
        const ly = 58 + idx * ((this.height - 92) / 5);
        const lc = this.leftCards[idx];
        const sk = lc.color === COLORS.bull ? 'bull' : lc.color === COLORS.bear ? 'bear' : lc.color === COLORS.purple ? 'purple' : 'ice';
        this.spawnStrandPacket(184, ly, core.x, core.y, lc.color, sk, 0.45, 0.013, false);

        const rIdx = Math.floor(Math.random() * 6);
        const ry = 104 + rIdx * ((this.height - 134) / 5);
        const rb = this.rightBlocks[rIdx];
        const rCol = rb.side === 'BUY' ? COLORS.bull : rb.side === 'SELL' ? COLORS.bear : COLORS.amber;
        const rSk = rb.side === 'BUY' ? 'bull' : rb.side === 'SELL' ? 'bear' : 'amber';
        this.spawnStrandPacket(core.x, core.y, this.width - 236, ry, rCol, rSk, 0.45, 0.013, false);
      }
    }

    const k = 180;
    const damp = 24;
    for (const n of this.nodes.values()) {
      const force = -k * (n.scale - 1) - damp * n.scaleVel;
      n.scaleVel += force * dt;
      n.scale += n.scaleVel * dt;
      if (n.ringAlpha > 0) n.ringAlpha = Math.max(0, n.ringAlpha - dt * 1.4);
    }

    if (this.vetoAlpha > 0) this.vetoAlpha = Math.max(0, this.vetoAlpha - dt * 0.45);
    if (this.shockwaveAlpha > 0) {
      this.shockwaveRadius += dt * 165;
      this.shockwaveAlpha = Math.max(0, this.shockwaveAlpha - dt * 1.15);
    }

    for (let i = 0; i < POOL_SIZE; i++) {
      const p = this.pool[i];
      if (!p.active) continue;
      p.t += p.speed;
      if (p.t >= 1) p.active = false;
    }
  }

  isEdgeHighlighted(srcId, dstId) {
    if (!this.hoveredNodeId) return true;
    return srcId === this.hoveredNodeId || dstId === this.hoveredNodeId;
  }

  drawSpatialOrbitRings(ctx, nowMs) {
    // 3 tilted 3D gyroscope rings around core
    const tilts = [
      { rx: 155, ry: 52, rot: this.yaw * 0.6, col: 'rgba(56, 189, 248, 0.16)' },
      { rx: 175, ry: 64, rot: -this.yaw * 0.4 + 0.9, col: 'rgba(14, 203, 129, 0.14)' },
      { rx: 192, ry: 44, rot: this.pitch * 1.2 + 2.1, col: 'rgba(240, 185, 11, 0.12)' }
    ];
    const cx = this.width * 0.49;
    const cy = this.height * 0.52;

    for (const r of tilts) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(r.rot);
      ctx.strokeStyle = r.col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, r.rx * this.zoom, r.ry * this.zoom, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Upper hemisphere telemetry dial ticks (like high-craft radar arc)
    const arcR = 205 * this.zoom;
    for (let i = -10; i <= 10; i++) {
      const ang = -Math.PI / 2 + i * 0.11 + Math.sin(nowMs * 0.0005) * 0.02;
      const inner = arcR - (i % 2 === 0 ? 12 : 6);
      ctx.strokeStyle = i % 5 === 0 ? 'rgba(56, 189, 248, 0.42)' : 'rgba(100, 116, 139, 0.22)';
      ctx.lineWidth = i % 5 === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
      ctx.lineTo(cx + Math.cos(ang) * arcR, cy + Math.sin(ang) * arcR);
      ctx.stroke();
    }
  }

  drawLeftSparklineCards(ctx, core) {
    const h = this.height;
    const cardW = 148;
    const cardH = Math.min(62, (h - 70) / 6 - 6);

    for (let i = 0; i < this.leftCards.length; i++) {
      const c = this.leftCards[i];
      const x = 14;
      const y = 30 + i * ((h - 92) / 5);
      const sy = y + cardH * 0.5;
      const tagX = x + cardW + 8;

      // S-curve data strand to 3D Core
      if (core) {
        const dx = (core.x - (tagX + 28)) * 0.48;
        ctx.strokeStyle = c.color + '40';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(tagX + 28, sy);
        ctx.bezierCurveTo(tagX + 28 + dx, sy, core.x - dx, core.y, core.x, core.y);
        ctx.stroke();
      }

      // Sleek dark card + top accent hairline
      ctx.fillStyle = 'rgba(13, 17, 23, 0.90)';
      ctx.strokeStyle = c.color + '44';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, cardW, cardH);
      ctx.strokeRect(x, y, cardW, cardH);

      ctx.fillStyle = c.color;
      ctx.fillRect(x, y, 2, cardH);

      ctx.fillStyle = COLORS.muted;
      ctx.font = "600 8.5px 'JetBrains Mono', monospace";
      ctx.textAlign = 'left';
      ctx.fillText(c.label, x + 8, y + 14);

      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'right';
      ctx.fillText(c.valueText, x + cardW - 6, y + 14);

      // Area-filled sparkline
      const pts = c.history;
      if (pts.length > 1) {
        ctx.beginPath();
        for (let j = 0; j < pts.length; j++) {
          const px = x + 8 + (j / (pts.length - 1)) * (cardW - 16);
          const py = y + cardH - 6 - ((pts[j] / 100) * (cardH - 24));
          if (j === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = c.color;
        ctx.lineWidth = 1.3;
        ctx.stroke();

        ctx.lineTo(x + cardW - 8, y + cardH - 5);
        ctx.lineTo(x + 8, y + cardH - 5);
        ctx.closePath();
        ctx.fillStyle = c.color + '18';
        ctx.fill();
      }

      // Small pill connector badge ([MOM], [FLOW], etc.)
      ctx.fillStyle = COLORS.panel;
      ctx.strokeStyle = c.color + '88';
      ctx.fillRect(tagX, sy - 8, 28, 16);
      ctx.strokeRect(tagX, sy - 8, 28, 16);
      ctx.fillStyle = c.color;
      ctx.font = "700 8px 'JetBrains Mono', monospace";
      ctx.textAlign = 'center';
      ctx.fillText(c.tag, tagX + 14, sy + 3);
    }
  }

  drawRightScoreBlocks(ctx, core) {
    const w = this.width;
    const h = this.height;
    const blockW = 224;
    const x = w - blockW - 14;

    // Top-right Decision Ladder Histogram
    ctx.fillStyle = 'rgba(13, 17, 23, 0.90)';
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.fillRect(x, 14, blockW, 56);
    ctx.strokeRect(x, 14, blockW, 56);
    ctx.fillStyle = COLORS.muted;
    ctx.font = "600 8.5px 'JetBrains Mono', monospace";
    ctx.textAlign = 'left';
    ctx.fillText(`DECISION LADDER · ${this.bullForce >= 55 ? 'BUY' : this.bearForce >= 55 ? 'SELL' : 'WAIT'}`, x + 8, 28);

    const barW = (blockW - 20) / this.ladderBins.length;
    for (let i = 0; i < this.ladderBins.length; i++) {
      const val = this.ladderBins[i];
      const bh = (val / 100) * 28;
      ctx.fillStyle = i >= 6 ? COLORS.bull : i <= 3 ? COLORS.bear : COLORS.amber;
      ctx.fillRect(x + 8 + i * barW, 62 - bh, barW - 2, bh);
    }

    // 6 Sleek 0-100 Score Rows (Green=BUY, Red=SELL, Amber=WAIT)
    const blockH = Math.min(60, (h - 104) / 6 - 6);
    for (let i = 0; i < this.rightBlocks.length; i++) {
      const b = this.rightBlocks[i];
      const y = 80 + i * ((h - 110) / 5);
      const col = b.side === 'BUY' ? COLORS.bull : b.side === 'SELL' ? COLORS.bear : COLORS.amber;

      if (core) {
        const sy = y + blockH * 0.5;
        const dx = (x - core.x) * 0.48;
        ctx.strokeStyle = col + '40';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(core.x, core.y);
        ctx.bezierCurveTo(core.x + dx, core.y, x - dx, sy, x, sy);
        ctx.stroke();
      }

      ctx.fillStyle = 'rgba(13, 17, 23, 0.92)';
      ctx.strokeStyle = col + '44';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, blockW, blockH);
      ctx.strokeRect(x, y, blockW, blockH);

      // Compact refined 0-100 numeric badge
      const badgeW = 30;
      const badgeH = 24;
      const by = y + (blockH - badgeH) / 2;
      ctx.fillStyle = col + '22';
      ctx.strokeStyle = col;
      ctx.fillRect(x + 7, by, badgeW, badgeH);
      ctx.strokeRect(x + 7, by, badgeW, badgeH);

      ctx.fillStyle = col;
      ctx.font = "700 11px 'JetBrains Mono', monospace";
      ctx.textAlign = 'center';
      ctx.fillText(String(b.score), x + 7 + badgeW / 2, by + 16);

      // Side + Title + Reason + micro progress bar
      ctx.fillStyle = col;
      ctx.font = "700 9px 'JetBrains Mono', monospace";
      ctx.textAlign = 'left';
      ctx.fillText(`${b.side} · ${b.title}`, x + 44, y + 17);

      ctx.fillStyle = COLORS.muted;
      ctx.font = "400 8.5px 'JetBrains Mono', monospace";
      ctx.fillText((b.reason || '').slice(0, 27), x + 44, y + 31);

      // Micro 0-100 progress bar
      ctx.fillStyle = '#18202C';
      ctx.fillRect(x + 44, y + blockH - 9, blockW - 54, 2);
      ctx.fillStyle = col;
      ctx.fillRect(x + 44, y + blockH - 9, ((blockW - 54) * b.score) / 100, 2);
    }
  }

  render(nowMs) {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.width;
    const h = this.height;

    if (this.layoutMode === '3d') this.update3DProjections();

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = COLORS.grid;
    for (let x = 24; x < w; x += 28) {
      for (let y = 24; y < h; y += 28) {
        ctx.fillRect(x, y, 1, 1);
      }
    }

    const core = this.nodes.get('COUNCIL_DEBATE');

    if (this.layoutMode === '3d') {
      this.drawSpatialOrbitRings(ctx, nowMs);
      this.drawLeftSparklineCards(ctx, core);
      this.drawRightScoreBlocks(ctx, core);

      // Additive 3D Geodesic Shell Particles with Depth-of-Field
      const yaw = this.yaw + this.parallaxX;
      const pitch = this.pitch + this.parallaxY;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      const fov = 560 * this.zoom;
      const dist = 485;
      const cx = w * 0.49;
      const cyScreen = h * 0.52;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < SHELL_COUNT; i++) {
        const pulseR = 1 + Math.sin(nowMs * 0.0015 + this.shellPhase[i]) * 0.025;
        const ox = this.shellX[i] * pulseR;
        const oy = this.shellY[i] * pulseR;
        const oz = this.shellZ[i] * pulseR;
        const x1 = ox * cy - oz * sy;
        const z1 = ox * sy + oz * cy;
        const y2 = oy * cp - z1 * sp;
        const z2 = oy * sp + z1 * cp;
        const sc = fov / Math.max(120, dist + z2);
        const sx = cx + x1 * sc;
        const syScreen = cyScreen + y2 * sc;

        const depth = Math.max(0.08, Math.min(0.95, 1 - (z2 + 170) / 360));
        if (this.shellLayer[i] === 1) {
          ctx.fillStyle = `rgba(14, 203, 129, ${(depth * 0.55).toFixed(2)})`;
        } else if (this.shellLayer[i] === 0) {
          ctx.fillStyle = `rgba(240, 185, 11, ${(depth * 0.52).toFixed(2)})`;
        } else {
          ctx.fillStyle = `rgba(56, 189, 248, ${(depth * 0.42).toFixed(2)})`;
        }
        const psz = (this.shellLayer[i] === 1 ? 2.1 : 1.5) * sc * (0.7 + depth * 0.5);
        ctx.fillRect(sx, syScreen, psz, psz);
      }

      // Inner Rotating Polyhedron Lattice
      ctx.strokeStyle = 'rgba(240, 185, 11, 0.32)';
      ctx.lineWidth = 1;
      for (const [a, b] of this.polyEdges) {
        const pa = this.project3D(...this.polyVerts[a]);
        const pb = this.project3D(...this.polyVerts[b]);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      for (let i = 0; i < SYNAPSE_EDGES.length; i++) {
        const [sId, dId] = SYNAPSE_EDGES[i];
        const s = this.nodes.get(sId);
        const d = this.nodes.get(dId);
        if (!s || !d) continue;
        const hi = this.isEdgeHighlighted(sId, dId);
        const dx = (d.x - s.x) * 0.42;
        ctx.strokeStyle = hi && this.hoveredNodeId ? '#3B4B63' : COLORS.synapseRest;
        ctx.globalAlpha = hi ? 0.85 : 0.16;
        ctx.lineWidth = hi && this.hoveredNodeId ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.bezierCurveTo(s.x + dx, s.y, d.x - dx, d.y, d.x, d.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Additive Comet-Tail Electron Flux Packets
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < POOL_SIZE; i++) {
      const p = this.pool[i];
      if (!p.active) continue;

      let x0 = p.x0, y0 = p.y0, cx1 = p.cx1, cy1 = p.cy1, cx2 = p.cx2, cy2 = p.cy2, x1 = p.x1, y1 = p.y1;
      if (!p.useCoords) {
        const s = this.nodes.get(p.srcId);
        const d = this.nodes.get(p.dstId);
        if (!s || !d) continue;
        x0 = s.x; y0 = s.y; x1 = d.x; y1 = d.y;
        const dx = (x1 - x0) * 0.42;
        cx1 = x0 + dx; cy1 = y0; cx2 = x1 - dx; cy2 = y1;
      }

      const evalPt = tVal => {
        const mt = 1 - tVal;
        return [
          mt * mt * mt * x0 + 3 * mt * mt * tVal * cx1 + 3 * mt * tVal * tVal * cx2 + tVal * tVal * tVal * x1,
          mt * mt * mt * y0 + 3 * mt * mt * tVal * cy1 + 3 * mt * tVal * tVal * cy2 + tVal * tVal * tVal * y1
        ];
      };

      let t = p.t;
      if (p.deflect && t > 0.5) t = 1.0 - t;
      const [x, y] = evalPt(t);
      const [tx, ty] = evalPt(Math.max(0, t - 0.045));

      ctx.strokeStyle = p.color;
      ctx.lineWidth = 1.4 + p.weight * 1.2;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();

      const stamp = this.sprites[p.spriteKey] || this.sprites.ice;
      const sz = 18 + p.weight * 8;
      ctx.drawImage(stamp, x - sz / 2, y - sz / 2, sz, sz);
    }
    ctx.restore();

    // Depth-sorted 3D Orbiting Agent Nodes & Central Core
    const sortedNodes = Array.from(this.nodes.values()).sort((a, b) => b.z - a.z);
    const breath = 0.5 + 0.5 * Math.sin((nowMs / 4000) * Math.PI * 2);

    for (const n of sortedNodes) {
      if (this.layoutMode === '3d' && n.layer === 0) continue;
      const dim = this.hoveredNodeId && !this.isEdgeHighlighted(n.id, n.id);
      const depthAlpha = this.layoutMode === '3d' && n.layer === 1
        ? Math.max(0.45, Math.min(1, 1 - (n.z + 150) / 420))
        : 1;
      ctx.globalAlpha = (dim ? 0.25 : 1) * depthAlpha;

      const baseR = n.id === 'COUNCIL_DEBATE' ? 23 : 8;
      const r = baseR * n.scale * Math.max(0.75, Math.min(1.25, n.pScale));

      ctx.fillStyle = COLORS.panel;
      ctx.strokeStyle = n.ringAlpha > 0.05 ? n.color : (this.selectedNodeId === n.id ? COLORS.ice : '#2D3748');
      ctx.lineWidth = n.ringAlpha > 0.05 ? 1.6 : 1;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (n.id === 'COUNCIL_DEBATE') {
        const bullAngle = (this.bullForce / 100) * Math.PI * 2;
        ctx.strokeStyle = COLORS.bull;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6, -Math.PI / 2, -Math.PI / 2 + bullAngle);
        ctx.stroke();

        ctx.strokeStyle = COLORS.bear;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6, -Math.PI / 2 + bullAngle, -Math.PI / 2 + Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = `rgba(56, 189, 248, ${0.12 + breath * 0.14})`;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r - 3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = COLORS.text;
        ctx.font = "700 13px 'JetBrains Mono', monospace";
        ctx.textAlign = 'center';
        ctx.fillText(`${this.consensusScore}`, n.x, n.y + 5);
      }

      if (n.ringAlpha > 0.02) {
        ctx.strokeStyle = n.color;
        ctx.globalAlpha = n.ringAlpha * (dim ? 0.2 : 0.75);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6 * (1 - n.ringAlpha * 0.4), 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = (dim ? 0.25 : 1) * depthAlpha;
      }

      ctx.fillStyle = COLORS.text;
      ctx.font = "600 9px 'JetBrains Mono', monospace";
      ctx.textAlign = 'center';
      ctx.fillText(n.label, n.x, n.y + r + 12);
    }
    ctx.globalAlpha = 1;

    if (this.shockwaveAlpha > 0.02 && core) {
      ctx.strokeStyle = `rgba(240, 185, 11, ${this.shockwaveAlpha.toFixed(2)})`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(core.x, core.y, this.shockwaveRadius, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (this.vetoAlpha > 0.02 && core) {
      ctx.fillStyle = `rgba(240, 185, 11, ${this.vetoAlpha})`;
      ctx.font = "700 11px 'JetBrains Mono', monospace";
      ctx.textAlign = 'center';
      ctx.fillText(this.vetoLabel.slice(0, 44), core.x, 22);
    }
  }

  destroy() {
    this.stopLoop();
    clearTimeout(this.resizeTimer);
    this.resizeObserver?.disconnect();
    document.removeEventListener('visibilitychange', this._onVis);
  }
}
