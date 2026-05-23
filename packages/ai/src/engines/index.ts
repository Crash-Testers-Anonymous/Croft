/**
 * Picks the chat backend from env. Ollama is the default because it's what
 * docker-compose.yml provisions out of the box, but nothing about the
 * persona system requires it — set AI_PROVIDER=openai and AI_BASE_URL to
 * point at any already-running OpenAI-compatible endpoint (your own Ollama's
 * /v1 route, LM Studio, vLLM, OpenAI, ...) instead. The whole feature is
 * optional: if no base URL resolves, `resolveChatEngine()` returns undefined
 * and callers surface a clear "not configured" error rather than the
 * service refusing to start.
 */
import { CHAT_TIMEOUT_MS } from '../config.js';
import { createOllamaEngine } from './ollama.js';
import { createOpenAiCompatibleEngine } from './openai-compatible.js';
import type { ChatEngine } from './types.js';

export type { ChatEngine, ChatEngineStatus } from './types.js';

export type AiProvider = 'ollama' | 'openai';

export interface AiEngineConfig {
  provider: AiProvider;
  baseUrl?: string;
  apiKey?: string;
  timeoutMs: number;
}

export function loadEngineConfigFromEnv(): AiEngineConfig {
  const provider = (process.env.AI_PROVIDER as AiProvider | undefined) ?? 'ollama';
  // OLLAMA_URL is kept as a fallback for the docker-compose default and for
  // anyone who set it up before AI_BASE_URL existed.
  const baseUrl = process.env.AI_BASE_URL ?? process.env.OLLAMA_URL;
  const apiKey = process.env.AI_API_KEY;
  return { provider, baseUrl, apiKey, timeoutMs: CHAT_TIMEOUT_MS };
}

/** Returns undefined when no endpoint is configured — chat/commentary/moderation features no-op cleanly. */
export function resolveChatEngine(config: AiEngineConfig): ChatEngine | undefined {
  if (!config.baseUrl) return undefined;
  switch (config.provider) {
    case 'openai':
      return createOpenAiCompatibleEngine(config.baseUrl, config.timeoutMs, config.apiKey);
    default:
      return createOllamaEngine(config.baseUrl, config.timeoutMs);
  }
}
