import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadEngineConfigFromEnv, resolveChatEngine } from './index.js';

const ENV_KEYS = ['AI_PROVIDER', 'AI_BASE_URL', 'OLLAMA_URL', 'AI_API_KEY'] as const;
let savedEnv: Record<string, string | undefined>;

describe('loadEngineConfigFromEnv', () => {
  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('defaults to provider ollama with no base URL when nothing is set', () => {
    const config = loadEngineConfigFromEnv();
    expect(config.provider).toBe('ollama');
    expect(config.baseUrl).toBeUndefined();
  });

  it('reads AI_BASE_URL for the base URL', () => {
    process.env.AI_BASE_URL = 'http://ai-host:11434';
    expect(loadEngineConfigFromEnv().baseUrl).toBe('http://ai-host:11434');
  });

  it('falls back to OLLAMA_URL when AI_BASE_URL is unset', () => {
    process.env.OLLAMA_URL = 'http://legacy-ollama:11434';
    expect(loadEngineConfigFromEnv().baseUrl).toBe('http://legacy-ollama:11434');
  });

  it('prefers AI_BASE_URL over OLLAMA_URL when both are set', () => {
    process.env.AI_BASE_URL = 'http://new:1234';
    process.env.OLLAMA_URL = 'http://legacy:11434';
    expect(loadEngineConfigFromEnv().baseUrl).toBe('http://new:1234');
  });

  it('reads AI_PROVIDER and AI_API_KEY', () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'sk-test';
    const config = loadEngineConfigFromEnv();
    expect(config.provider).toBe('openai');
    expect(config.apiKey).toBe('sk-test');
  });
});

describe('resolveChatEngine', () => {
  it('returns undefined when no baseUrl is configured (feature disabled cleanly)', () => {
    expect(resolveChatEngine({ provider: 'ollama', timeoutMs: 5000 })).toBeUndefined();
  });

  it('returns an Ollama-backed engine by default', () => {
    const engine = resolveChatEngine({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434',
      timeoutMs: 5000,
    });
    expect(engine).toBeDefined();
    expect(typeof engine?.chat).toBe('function');
    expect(typeof engine?.checkHealth).toBe('function');
  });

  it('returns an OpenAI-compatible engine when provider is openai', () => {
    const engine = resolveChatEngine({
      provider: 'openai',
      baseUrl: 'http://localhost:1234',
      apiKey: 'sk-test',
      timeoutMs: 5000,
    });
    expect(engine).toBeDefined();
    expect(typeof engine?.chat).toBe('function');
  });
});
