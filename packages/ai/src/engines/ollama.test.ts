import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOllamaEngine, OllamaError } from './ollama.js';

function mockFetchOnce(
  response: Partial<Response> & { json?: () => Promise<unknown>; text?: () => Promise<string> },
) {
  const fullResponse = {
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '',
    ...response,
  } as Response;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fullResponse));
  return fullResponse;
}

describe('createOllamaEngine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('checkHealth', () => {
    it('returns ok:true with the model name list on a healthy /api/tags response', async () => {
      mockFetchOnce({ json: async () => ({ models: [{ name: 'llama3' }, { name: 'mistral' }] }) });
      const engine = createOllamaEngine('http://localhost:11434', 5000);

      const status = await engine.checkHealth();

      expect(status).toEqual({ ok: true, models: ['llama3', 'mistral'] });
    });

    it('returns ok:false with an empty model list when the endpoint returns non-2xx', async () => {
      mockFetchOnce({ ok: false, status: 500 });
      const engine = createOllamaEngine('http://localhost:11434', 5000);

      const status = await engine.checkHealth();

      expect(status).toEqual({ ok: false, models: [], error: 'Ollama returned HTTP 500' });
    });

    it('returns ok:false when fetch itself throws (e.g. connection refused)', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
      const engine = createOllamaEngine('http://localhost:11434', 5000);

      const status = await engine.checkHealth();

      expect(status).toEqual({ ok: false, models: [], error: 'ECONNREFUSED' });
    });

    it('treats a missing models array as an empty list', async () => {
      mockFetchOnce({ json: async () => ({}) });
      const engine = createOllamaEngine('http://localhost:11434', 5000);
      expect(await engine.checkHealth()).toEqual({ ok: true, models: [] });
    });
  });

  describe('chat', () => {
    it('posts to /api/chat with model/messages/stream:false and returns message.content', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ message: { content: 'a generated reply' } }),
        text: async () => '',
      } as Response);
      vi.stubGlobal('fetch', fetchMock);
      const engine = createOllamaEngine('http://localhost:11434', 30_000);

      const result = await engine.chat('llama3', [{ role: 'user', content: 'hi' }]);

      expect(result).toBe('a generated reply');
      const [url, options] = fetchMock.mock.calls[0];
      expect(String(url)).toBe('http://localhost:11434/api/chat');
      expect(JSON.parse(options.body)).toEqual({
        model: 'llama3',
        messages: [{ role: 'user', content: 'hi' }],
        stream: false,
      });
    });

    it('throws OllamaError on a non-2xx response', async () => {
      mockFetchOnce({ ok: false, status: 503, text: async () => 'model not loaded' });
      const engine = createOllamaEngine('http://localhost:11434', 5000);

      await expect(engine.chat('llama3', [])).rejects.toThrow(OllamaError);
    });

    it('throws OllamaError when message.content is missing/not a string', async () => {
      mockFetchOnce({ json: async () => ({ message: {} }) });
      const engine = createOllamaEngine('http://localhost:11434', 5000);

      await expect(engine.chat('llama3', [])).rejects.toThrow(
        'Ollama response missing message.content',
      );
    });
  });
});
