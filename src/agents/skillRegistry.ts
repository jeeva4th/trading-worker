import * as fs from 'fs';
import * as path from 'path';

export type SkillCategory =
  | 'TRADE_ENTRY'
  | 'MARKET_ANALYSIS'
  | 'PATTERN_ANALYSIS'
  | 'SMC_LIQUIDITY'
  | 'RISK_MANAGEMENT'
  | 'QUANT_VALIDATION'
  | 'ENGINEERING';

export interface AgentSkill {
  name: string;
  description: string;
  category: SkillCategory;
  sourcePath: string;
  license?: string;
  author?: string;
  version?: string;
  keyRules: string[];
  sections: string[];
  references: string[];
  rawContent: string;
  bodySummary: string;
}

export interface AgentSkillBinding {
  agent: string;
  skills: string[];
  capabilities: string[];
}

const DEFAULT_AGENT_SKILL_BINDINGS: AgentSkillBinding[] = [
  {
    agent: 'Market Structure Analyst',
    skills: ['smc', 'smc-ict-liquidity', 'technical-analyst', 'channel-trading', 'triangle-patterns', 'wedge-patterns'],
    capabilities: ['BOS/CHoCH structure', 'Channel boundaries', 'Triangle & wedge breakouts', 'Trend classification']
  },
  {
    agent: 'Liquidity Intelligence',
    skills: ['smc', 'smc-ict-liquidity', 'liquidation-heatmap', 'market-microstructure', 'double-top-bottom', 'head-and-shoulders'],
    capabilities: ['Order blocks & FVG zones', 'Liquidity sweeps & heatmaps', 'Double top/bottom & H&S traps']
  },
  {
    agent: 'Technical Analyst',
    skills: [
      'technical-analyst',
      'technical-analysis',
      'rsi-divergence',
      'fibonacci-trading',
      'channel-trading',
      'cup-and-handle',
      'flag-pennant',
      'triangle-patterns',
      'wedge-patterns',
      'uptrend-analyzer'
    ],
    capabilities: [
      'Systematic trend/S&R/MA/volume framework',
      'Classical chart pattern geometry',
      'Fibonacci pullback & RSI divergence timing',
      'Uptrend participation scoring'
    ]
  },
  {
    agent: 'Price Action Specialist',
    skills: [
      'candlestick',
      'smc',
      'pre-trade-discipline-gate',
      'stop-loss-strategies',
      'fibonacci-trading',
      'double-top-bottom',
      'head-and-shoulders',
      'flag-pennant',
      'wedge-patterns'
    ],
    capabilities: [
      '13-pattern composite candlestick scoring',
      'Pre-trade entry discipline & anti-chase gating',
      'Structural & ATR stop-loss placement'
    ]
  },
  {
    agent: 'Risk Management Specialist',
    skills: [
      'pre-trade-discipline-gate',
      'position-sizer',
      'position-sizing',
      'risk-reward-ratio',
      'drawdown-circuit-breaker',
      'stop-loss-strategies',
      'ml4t-kill-switch',
      'ml4t-position-sizing',
      'ml4t-cost-model'
    ],
    capabilities: [
      'Fixed-fractional, ATR & Kelly position sizing',
      'Net-of-cost R:R & EV entry filtering',
      'Drawdown circuit breakers & kill switches'
    ]
  },
  {
    agent: 'Strategy Director',
    skills: [
      'pre-trade-discipline-gate',
      'exposure-coach',
      'risk-reward-ratio',
      'technical-analyst',
      'market-breadth-analyzer',
      'market-top-detector',
      'uptrend-analyzer',
      'mit-trader'
    ],
    capabilities: ['Pre-trade GO/WAIT synthesis', 'Exposure posture & top-risk gating', 'Cross-skill signal resolution']
  },
  {
    agent: 'Volume & Order Flow',
    skills: ['market-microstructure', 'liquidation-heatmap', 'technical-analyst', 'market-top-detector', 'smc'],
    capabilities: ['Volume & microstructure delta confirmation', 'Distribution day & liquidation clusters', 'Institutional absorption']
  },
  {
    agent: 'Multi-Timeframe Analyst',
    skills: ['multi-timeframe-analysis', 'technical-analyst', 'channel-trading', 'smc'],
    capabilities: ['3-screen HTF/MTF/LTF confluence scoring', 'Multi-timeframe channel alignment']
  },
  {
    agent: 'Market Regime Detector',
    skills: ['crypto-regime-analyzer', 'exposure-coach', 'market-breadth-analyzer', 'uptrend-analyzer', 'market-top-detector', 'breadth-chart-analyst'],
    capabilities: ['Market breadth & crypto regime posture', 'Uptrend participation & sector rotation', 'Distribution-day top risk']
  },
  {
    agent: 'Trade Opportunity Scanner',
    skills: [
      'vcp-screener',
      'nse-trading-toolkit',
      'rsi-divergence',
      'cup-and-handle',
      'flag-pennant',
      'triangle-patterns',
      'wedge-patterns',
      'double-top-bottom',
      'head-and-shoulders',
      'channel-trading',
      'candlestick',
      'smc'
    ],
    capabilities: ['VCP & breakout candidate screening', 'Full pattern-library & NSE/global scanning']
  },
  {
    agent: 'Trade Exit Specialist',
    skills: ['exit-manager', 'trailing-stops', 'stop-loss-strategies', 'risk-reward-ratio'],
    capabilities: ['ATR/Chandelier/structure trailing stops', 'Partial TP, time-stops & break-even management']
  },
  {
    agent: 'Self-Improvement Intel',
    skills: ['quant-backtest-guard', 'execution-model', 'ml4t-walk-forward-cv', 'ml4t-cost-model', 'mit-trader'],
    capabilities: ['Temporal walk-forward & lookahead validation', 'Net-of-cost expectancy & slippage audits']
  },
  {
    agent: 'QuantChatAgent',
    skills: [
      'pre-trade-discipline-gate',
      'position-sizer',
      'position-sizing',
      'stop-loss-strategies',
      'trailing-stops',
      'risk-reward-ratio',
      'drawdown-circuit-breaker',
      'exposure-coach',
      'vcp-screener',
      'fibonacci-trading',
      'multi-timeframe-analysis',
      'rsi-divergence',
      'nse-trading-toolkit',
      'technical-analyst',
      'technical-analysis',
      'market-breadth-analyzer',
      'uptrend-analyzer',
      'market-top-detector',
      'breadth-chart-analyst',
      'candlestick',
      'smc',
      'channel-trading',
      'cup-and-handle',
      'double-top-bottom',
      'flag-pennant',
      'head-and-shoulders',
      'triangle-patterns',
      'wedge-patterns',
      'mit-trader'
    ],
    capabilities: [
      'On-demand pre-trade entry gating, sizing & SL/TP planning',
      'Skill-grounded market & chart pattern analysis'
    ]
  }
];

function classifySkill(name: string, description: string): SkillCategory {
  const n = name.toLowerCase();
  const text = `${name} ${description}`.toLowerCase();
  if (/(pre-trade-discipline-gate|position-sizer|position-sizing|stop-loss-strategies|trailing-stops|exit-manager|risk-reward-ratio|drawdown-circuit-breaker|exposure-coach|vcp-screener|fibonacci-trading|nse-trading-toolkit)/.test(n)) {
    return 'TRADE_ENTRY';
  }
  if (/(smc-ict-liquidity|liquidation-heatmap|market-microstructure|^smc$|smart money|order block|fair-value gap|liquidity)/.test(text)) {
    return 'SMC_LIQUIDITY';
  }
  if (/(candlestick|channel|cup-and-handle|double-top|flag-pennant|head-and-shoulders|triangle|wedge|rsi-divergence|pattern)/.test(text)) {
    return 'PATTERN_ANALYSIS';
  }
  if (/(walk-forward|cost-model|backtest|execution-model)/.test(text)) {
    return 'QUANT_VALIDATION';
  }
  if (/(technical-analyst|technical-analysis|multi-timeframe|breadth|uptrend|market-top|regime|mit-trader|market)/.test(text)) {
    return 'MARKET_ANALYSIS';
  }
  if (/(kill-switch|risk)/.test(text)) {
    return 'RISK_MANAGEMENT';
  }
  return 'ENGINEERING';
}

function parseFrontmatter(content: string): {
  meta: Record<string, string>;
  body: string;
} {
  const normalized = content.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: normalized };
  }

  const meta: Record<string, string> = {};
  const lines = match[1].split('\n');
  for (const line of lines) {
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.+?)\s*$/);
    if (kv) {
      const key = kv[1].trim();
      const val = kv[2].trim().replace(/^['"]|['"]$/g, '');
      if (val && !meta[key]) {
        meta[key] = val;
      }
    }
  }
  return { meta, body: match[2] };
}

function extractSectionsAndRules(body: string): {
  sections: string[];
  keyRules: string[];
  bodySummary: string;
} {
  const lines = body.split('\n');
  const sections: string[] = [];
  const keyRules: string[] = [];
  let inRulesSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const heading = line.match(/^#{2,3}\s+(.+)$/);
    if (heading) {
      const title = heading[1].trim();
      sections.push(title);
      inRulesSection = /(key rules|signal logic|workflow|evidence|best practices|pattern structure|purpose)/i.test(title);
      continue;
    }
    if (inRulesSection && /^[-*]\s+/.test(line) && keyRules.length < 8) {
      keyRules.push(line.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').trim());
    }
  }

  const compactBody = body
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    sections,
    keyRules,
    bodySummary: compactBody.slice(0, 650)
  };
}

function resolveSkillsRootDir(customDir?: string): string {
  if (customDir && fs.existsSync(customDir)) return customDir;
  const candidates = [
    path.resolve(process.cwd(), '.agents', 'skills'),
    path.resolve(__dirname, '..', '..', '.agents', 'skills'),
    path.resolve(__dirname, '..', '..', '..', '.agents', 'skills')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return candidates[0];
}

/**
 * Runtime Agent Skill Registry.
 * Discovers installed `.agents/skills/<name>/SKILL.md` skills and binds their
 * analytical capabilities to the trading council and conversational agents.
 */
export class AgentSkillRegistry {
  private static cache: Map<string, AgentSkill> | null = null;
  private static loadedFromDir: string | null = null;

  static loadSkills(customDir?: string, forceReload = false): Map<string, AgentSkill> {
    const rootDir = resolveSkillsRootDir(customDir);
    if (!forceReload && this.cache && this.loadedFromDir === rootDir) {
      return this.cache;
    }

    const skills = new Map<string, AgentSkill>();
    if (!fs.existsSync(rootDir)) {
      this.cache = skills;
      this.loadedFromDir = rootDir;
      return skills;
    }

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      this.cache = skills;
      this.loadedFromDir = rootDir;
      return skills;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(rootDir, entry.name);
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillMdPath)) continue;

      try {
        const rawContent = fs.readFileSync(skillMdPath, 'utf8');
        const { meta, body } = parseFrontmatter(rawContent);
        const name = meta.name || entry.name;
        const description = meta.description || `Installed agent skill: ${name}`;
        const { sections, keyRules, bodySummary } = extractSectionsAndRules(body);

        const refsDir = path.join(skillDir, 'references');
        let references: string[] = [];
        if (fs.existsSync(refsDir)) {
          try {
            references = fs
              .readdirSync(refsDir)
              .filter(f => f.endsWith('.md'))
              .map(f => path.join('references', f));
          } catch {
            references = [];
          }
        }

        skills.set(name, {
          name,
          description,
          category: classifySkill(name, description),
          sourcePath: skillMdPath,
          license: meta.license,
          author: meta.author,
          version: meta.version,
          keyRules,
          sections,
          references,
          rawContent,
          bodySummary
        });
      } catch {
        // Ignore unreadable skill folders gracefully
      }
    }

    this.cache = skills;
    this.loadedFromDir = rootDir;
    return skills;
  }

  static getAllSkills(customDir?: string): AgentSkill[] {
    return Array.from(this.loadSkills(customDir).values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  static getSkill(name: string, customDir?: string): AgentSkill | undefined {
    return this.loadSkills(customDir).get(name);
  }

  static getSkillsByCategory(category: SkillCategory, customDir?: string): AgentSkill[] {
    return this.getAllSkills(customDir).filter(s => s.category === category);
  }

  static getMarketAndPatternSkills(customDir?: string): AgentSkill[] {
    return this.getAllSkills(customDir).filter(
      s =>
        s.category === 'TRADE_ENTRY' ||
        s.category === 'MARKET_ANALYSIS' ||
        s.category === 'PATTERN_ANALYSIS' ||
        s.category === 'SMC_LIQUIDITY'
    );
  }

  static getTradeEntrySkills(customDir?: string): AgentSkill[] {
    return this.getAllSkills(customDir).filter(s => s.category === 'TRADE_ENTRY');
  }

  static getSkillsForAgent(agentName: string, customDir?: string): AgentSkill[] {
    const installed = this.loadSkills(customDir);
    const binding = DEFAULT_AGENT_SKILL_BINDINGS.find(
      b => b.agent.toLowerCase() === agentName.trim().toLowerCase()
    );
    if (!binding) return [];
    return binding.skills
      .map(name => installed.get(name))
      .filter((s): s is AgentSkill => Boolean(s));
  }

  static getSkillNamesForAgent(agentName: string, customDir?: string): string[] {
    return this.getSkillsForAgent(agentName, customDir).map(s => s.name);
  }

  static findRelevantSkills(query: string, limit = 4, customDir?: string): AgentSkill[] {
    const all = this.getMarketAndPatternSkills(customDir);
    const lower = query.toLowerCase();
    const tokens = lower.split(/[^a-z0-9]+/).filter(t => t.length >= 2);

    const scored = all.map(skill => {
      let score = 0;
      const hay = `${skill.name} ${skill.description} ${skill.sections.join(' ')} ${skill.keyRules.join(' ')}`.toLowerCase();
      if (lower.includes(skill.name.toLowerCase())) score += 12;
      for (const tok of tokens) {
        if (skill.name.toLowerCase().includes(tok)) score += 5;
        else if (skill.description.toLowerCase().includes(tok)) score += 3;
        else if (hay.includes(tok)) score += 1;
      }
      // Boost core market/pattern skills on broad analysis queries
      if (/(analy[sz]|market|outlook|trend|setup|trade|chart|technical)/.test(lower) && skill.name === 'technical-analyst') {
        score += 4;
      }
      if (/(pattern|candle|hammer|engulf|star|breakout|reversal)/.test(lower) && (skill.category === 'PATTERN_ANALYSIS' || skill.name === 'candlestick')) {
        score += 3;
      }
      if (/(smc|ict|fvg|bos|choch|order block|liquidity|sweep)/.test(lower) && skill.name === 'smc') {
        score += 6;
      }
      if (/(breadth|top|crash|exhaustion|distribution|regime|uptrend)/.test(lower) && skill.category === 'MARKET_ANALYSIS') {
        score += 4;
      }
      return { skill, score };
    });

    const matches = scored
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(s => s.skill);

    if (matches.length > 0) return matches;
    // Default core market + pattern skills when query is general
    const defaults = ['technical-analyst', 'candlestick', 'smc', 'channel-trading'];
    return defaults
      .map(n => this.getSkill(n, customDir))
      .filter((s): s is AgentSkill => Boolean(s))
      .slice(0, limit);
  }

  /**
   * Formats compact skill guidance for LLM-backed agents (QuantChatAgent / AiTradingAnalyst).
   */
  static buildSkillPromptContext(queryOrAgent: string, maxChars = 1800, customDir?: string): string {
    const byAgent = this.getSkillsForAgent(queryOrAgent, customDir);
    const selected = byAgent.length > 0 ? byAgent.slice(0, 4) : this.findRelevantSkills(queryOrAgent, 4, customDir);
    if (selected.length === 0) return '';

    const blocks: string[] = [];
    let used = 0;
    for (const skill of selected) {
      const rules = skill.keyRules.slice(0, 3).map(r => `  - ${r}`).join('\n');
      const block = `[SKILL: ${skill.name} (${skill.category})] ${skill.description}${rules ? `\n${rules}` : ''}`;
      if (used + block.length > maxChars && blocks.length > 0) break;
      blocks.push(block);
      used += block.length + 2;
    }
    return blocks.join('\n');
  }

  static getAgentSkillMatrix(customDir?: string): Array<{
    agent: string;
    installedSkills: string[];
    capabilities: string[];
  }> {
    const installed = this.loadSkills(customDir);
    return DEFAULT_AGENT_SKILL_BINDINGS.map(binding => ({
      agent: binding.agent,
      installedSkills: binding.skills.filter(s => installed.has(s)),
      capabilities: binding.capabilities
    }));
  }
}
