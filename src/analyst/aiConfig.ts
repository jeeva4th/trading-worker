import path from 'path';
import { readJsonWithBackup, writeJsonAtomic } from '../utils/logger';

export type AiProviderId = 'auto' | 'gemini' | 'openai' | 'openai_compatible' | 'ollama';

export interface AiBrainConfig {
  provider: AiProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
  updatedAt: number;
}

export interface PublicAiBrainConfig {
  provider: AiProviderId;
  hasApiKey: boolean;
  maskedKey: string;
  model: string;
  baseUrl: string;
  envConfigured: boolean;
  updatedAt: number;
}

export class AiConfigStore {
  private filePath: string;
  private config: AiBrainConfig;

  constructor(dataDir = path.join(process.cwd(), 'data')) {
    this.filePath = path.join(dataDir, 'ai_config.json');
    this.config = this.loadFromDisk();
  }

  private loadFromDisk(): AiBrainConfig {
    const saved = readJsonWithBackup<Partial<AiBrainConfig>>(this.filePath);
    return {
      provider: saved?.provider || 'auto',
      apiKey: saved?.apiKey || '',
      model: saved?.model || '',
      baseUrl: saved?.baseUrl || '',
      updatedAt: saved?.updatedAt || 0
    };
  }

  reloadFromDisk(): void {
    this.config = this.loadFromDisk();
  }

  getResolved(): { provider: AiProviderId; apiKey: string; model: string; baseUrl: string } {
    const envGemini = process.env.GEMINI_API_KEY || '';
    const envOpenai = process.env.OPENAI_API_KEY || '';
    const envOllama = process.env.OLLAMA_URL || '';

    if (this.config.provider === 'gemini' || (this.config.provider === 'auto' && (this.config.apiKey && this.config.baseUrl.includes('google') || (!this.config.apiKey && envGemini)))) {
      return {
        provider: 'gemini',
        apiKey: this.config.apiKey || envGemini,
        model: this.config.model || process.env.GEMINI_MODEL || 'gemini-2.0-flash',
        baseUrl: this.config.baseUrl || 'https://generativelanguage.googleapis.com'
      };
    }

    if (this.config.provider === 'ollama' || (this.config.provider === 'auto' && !this.config.apiKey && envOllama)) {
      return {
        provider: 'ollama',
        apiKey: this.config.apiKey || '',
        model: this.config.model || process.env.OLLAMA_MODEL || 'qwen2.5:3b',
        baseUrl: (this.config.baseUrl || envOllama || 'http://127.0.0.1:11434').replace(/\/$/, '')
      };
    }

    if (this.config.provider === 'openai_compatible') {
      return {
        provider: 'openai_compatible',
        apiKey: this.config.apiKey || envOpenai,
        model: this.config.model || 'llama-3.3-70b-versatile',
        baseUrl: (this.config.baseUrl || 'https://api.groq.com/openai/v1').replace(/\/$/, '')
      };
    }

    if (this.config.provider === 'openai' || (this.config.provider === 'auto' && (this.config.apiKey || envOpenai))) {
      const key = this.config.apiKey || envOpenai;
      // Auto-detect Gemini AIza key vs Groq gsk_ key vs OpenAI sk- key
      if (this.config.provider === 'auto' && key.startsWith('AIza')) {
        return {
          provider: 'gemini',
          apiKey: key,
          model: this.config.model || process.env.GEMINI_MODEL || 'gemini-2.0-flash',
          baseUrl: 'https://generativelanguage.googleapis.com'
        };
      }
      if (this.config.provider === 'auto' && key.startsWith('gsk_')) {
        return {
          provider: 'openai_compatible',
          apiKey: key,
          model: this.config.model || 'llama-3.3-70b-versatile',
          baseUrl: 'https://api.groq.com/openai/v1'
        };
      }
      return {
        provider: 'openai',
        apiKey: key,
        model: this.config.model || process.env.OPENAI_MODEL || 'gpt-4o-mini',
        baseUrl: (this.config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
      };
    }

    return { provider: 'auto', apiKey: '', model: '', baseUrl: '' };
  }

  getPublic(): PublicAiBrainConfig {
    const resolved = this.getResolved();
    const key = resolved.apiKey || '';
    const maskedKey = key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : key ? '••••' : '';
    const envConfigured = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.OLLAMA_URL);
    return {
      provider: this.config.provider,
      hasApiKey: Boolean(key || resolved.provider === 'ollama'),
      maskedKey,
      model: resolved.model || this.config.model,
      baseUrl: resolved.baseUrl || this.config.baseUrl,
      envConfigured,
      updatedAt: this.config.updatedAt
    };
  }

  update(partial: Partial<AiBrainConfig>): PublicAiBrainConfig {
    if (partial.provider) this.config.provider = partial.provider;
    if (partial.apiKey !== undefined) {
      const k = String(partial.apiKey).trim();
      // Do not overwrite real key with masked placeholder
      if (!k.includes('...') && !k.includes('••••')) {
        this.config.apiKey = k;
      }
    }
    if (partial.model !== undefined) this.config.model = String(partial.model).trim();
    if (partial.baseUrl !== undefined) this.config.baseUrl = String(partial.baseUrl).trim();
    this.config.updatedAt = Date.now();
    writeJsonAtomic(this.filePath, this.config);
    return this.getPublic();
  }
}
