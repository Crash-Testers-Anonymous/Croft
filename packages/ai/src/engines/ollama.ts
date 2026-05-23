/** Ollama's native REST API (not the OpenAI-compat one — see openai-compatible.ts for that). */
import type { ChatMessage } from '../types.js';
import type { ChatEngine, ChatEngineStatus } from './types.js';

export class OllamaError extends Error {}

export function createOllamaEngine(baseUrl: string, timeoutMs: number): ChatEngine {
  return {
    async checkHealth(): Promise<ChatEngineStatus> {
      try {
        const res = await fetch(new URL('/api/tags', baseUrl), {
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          return { ok: false, models: [], error: `Ollama returned HTTP ${res.status}` };
        }
        const body = (await res.json()) as { models?: Array<{ name: string }> };
        return { ok: true, models: (body.models ?? []).map((m) => m.name) };
      } catch (err) {
        return { ok: false, models: [], error: (err as Error).message };
      }
    },

    async chat(model: string, messages: ChatMessage[]): Promise<string> {
      const res = await fetch(new URL('/api/chat', baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, stream: false }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new OllamaError(`Ollama chat request failed: HTTP ${res.status} ${await res.text()}`);
      }
      const body = (await res.json()) as { message?: { content?: string } };
      const content = body.message?.content;
      if (typeof content !== 'string') {
        throw new OllamaError('Ollama response missing message.content');
      }
      return content;
    },
  };
}
