import type { ChatMessage } from '../types.js';

export interface ChatEngineStatus {
  ok: boolean;
  models: string[];
  error?: string;
}

/**
 * Every persona talks to a model through this interface. Two implementations
 * ship out of the box (Ollama's native API and the OpenAI-compatible chat
 * completions API, which also covers Ollama's own /v1 endpoint, LM Studio,
 * vLLM, llama.cpp server, text-generation-webui, and OpenAI itself) — the
 * streamer picks one with AI_PROVIDER and points AI_BASE_URL at whatever
 * they already run. Nothing here requires Ollama specifically.
 */
export interface ChatEngine {
  checkHealth(): Promise<ChatEngineStatus>;
  chat(model: string, messages: ChatMessage[]): Promise<string>;
}
