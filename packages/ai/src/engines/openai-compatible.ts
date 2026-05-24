/**
 * OpenAI-compatible chat completions API — covers Ollama's own /v1 endpoint,
 * LM Studio, vLLM, llama.cpp server, text-generation-webui, OpenRouter, and
 * OpenAI itself. This is the path for "I already have an endpoint running,
 * just point at it" rather than requiring this service's own Ollama.
 */
import type { ChatMessage } from '../types.js';
import type { ChatEngine, ChatEngineStatus } from './types.js';

export class OpenAiCompatibleError extends Error {}

export function createOpenAiCompatibleEngine(
  baseUrl: string,
  timeoutMs: number,
  apiKey?: string,
): ChatEngine {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  return {
    async checkHealth(): Promise<ChatEngineStatus> {
      try {
        const res = await fetch(new URL('/v1/models', baseUrl), {
          headers,
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          return { ok: false, models: [], error: `Endpoint returned HTTP ${res.status}` };
        }
        const body = (await res.json()) as { data?: Array<{ id: string }> };
        return { ok: true, models: (body.data ?? []).map((m) => m.id) };
      } catch (err) {
        return { ok: false, models: [], error: (err as Error).message };
      }
    },

    async chat(model: string, messages: ChatMessage[]): Promise<string> {
      const res = await fetch(new URL('/v1/chat/completions', baseUrl), {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages, stream: false }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new OpenAiCompatibleError(
          `Chat completion request failed: HTTP ${res.status} ${await res.text()}`,
        );
      }
      const body = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        throw new OpenAiCompatibleError('Response missing choices[0].message.content');
      }
      return content;
    },
  };
}
