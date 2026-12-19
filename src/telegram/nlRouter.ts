export type ParsedNlIntent =
  | { type: 'DEX_AUDIT'; mint: string }
  | { type: 'PAUSE_BOT'; minutes: number }
  | { type: 'RESUME_BOT' }
  | { type: 'SCAN_SETUPS' }
  | { type: 'CLOSE_PARTIAL'; symbolHint: string; ratio: number }
  | { type: 'MOVE_BE'; symbolHint: string }
  | { type: 'KILL_SWITCH' }
  | { type: 'CHAT_ASK'; query: string };

const SOLANA_MINT_RE = /\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/;

export function detectSolanaMint(text: string): string | null {
  const trimmed = (text || '').trim();
  const match = SOLANA_MINT_RE.exec(trimmed);
  if (!match) return null;
  // Exclude common English words or hex hashes if any; Solana base58 mints are 32-44 chars without 0,O,I,l
  return match[1];
}

function resolveSymbolHint(text: string): string {
  const low = text.toLowerCase();
  if (low.includes('gold') || low.includes('xau')) return 'XAU/USD';
  if (low.includes('btc') || low.includes('bitcoin')) return 'BTC/USDT';
  if (low.includes('eth')) return 'ETH/USDT';
  if (low.includes('sol')) return 'SOL/USDT';
  if (low.includes('banknifty')) return 'BANKNIFTY';
  if (low.includes('nifty')) return 'NIFTY50';
  return '';
}

/**
 * Deterministic Natural Language & Fast Command Router.
 * Parses operational intents without LLM latency, falling back to QuantChatAgent for analysis queries.
 */
export function parseNaturalLanguageIntent(text: string): ParsedNlIntent {
  const trimmed = (text || '').trim();
  const low = trimmed.toLowerCase();

  const mint = detectSolanaMint(trimmed);
  if (mint && trimmed.split(/\s+/).length <= 3) {
    return { type: 'DEX_AUDIT', mint };
  }

  if (/\b(kill\s*switch|emergency\s*stop|halt\s*all)\b/i.test(low)) {
    return { type: 'KILL_SWITCH' };
  }

  const pauseMatch = /\bpause\b.*?\b(\d+)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)?\b/i.exec(low);
  if (pauseMatch) {
    const val = Number(pauseMatch[1] || 1);
    const unit = (pauseMatch[2] || 'h').startsWith('m') ? 1 : 60;
    return { type: 'PAUSE_BOT', minutes: Math.max(1, val * unit) };
  }
  if (/\bpause\s+bot\b/i.test(low)) {
    return { type: 'PAUSE_BOT', minutes: 60 };
  }

  if (/\b(resume\s+bot|start\s+bot|unpause)\b/i.test(low)) {
    return { type: 'RESUME_BOT' };
  }

  if (/\b(scan\s+setups|scan\s+markets|find\s+setups)\b/i.test(low)) {
    return { type: 'SCAN_SETUPS' };
  }

  if (/\bclose\b.*(50%|\bhalf\b)/i.test(low)) {
    return { type: 'CLOSE_PARTIAL', symbolHint: resolveSymbolHint(low), ratio: 0.5 };
  }

  if (/\b(move|set)\b.*\b(sl|stop)\b.*\b(be|breakeven|break\s*even)\b/i.test(low)) {
    return { type: 'MOVE_BE', symbolHint: resolveSymbolHint(low) };
  }

  return { type: 'CHAT_ASK', query: trimmed };
}
