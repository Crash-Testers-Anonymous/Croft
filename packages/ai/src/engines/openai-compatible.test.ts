import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenAiCompatibleEngine, OpenAiCompatibleError } from './openai-compatible.js';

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
  const fetchMock = vi.fn().mockResolvedValue(fullResponse);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('createOpenAiCompatibleEngine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('checkHealth', () => {
    it('returns ok:true with model ids from /v1/models', async () => {
      mockFetchOnce({ json: async () => ({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] }) });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 5000);

      expect(await engine.checkHealth()).toEqual({ ok: true, models: ['gpt-4o', 'gpt-4o-mini'] });
    });

    it('returns ok:false on a non-2xx response', async () => {
      mockFetchOnce({ ok: false, status: 401 });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 5000);

      expect(await engine.checkHealth()).toEqual({
        ok: false,
        models: [],
        error: 'Endpoint returned HTTP 401',
      });
    });

    it('returns ok:false when fetch throws', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')));
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 5000);

      expect(await engine.checkHealth()).toEqual({ ok: false, models: [], error: 'timeout' });
    });
  });

  describe('chat', () => {
    it('posts to /v1/chat/completions and returns choices[0].message.content', async () => {
      const fetchMock = mockFetchOnce({
        json: async () => ({ choices: [{ message: { content: 'a reply' } }] }),
      });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 30_000);

      const result = await engine.chat('gpt-4o', [{ role: 'user', content: 'hi' }]);

      expect(result).toBe('a reply');
      const [url] = fetchMock.mock.calls[0];
      expect(String(url)).toBe('http://localhost:1234/v1/chat/completions');
    });

    it('sends an Authorization: Bearer header when an apiKey is provided', async () => {
      const fetchMock = mockFetchOnce({
        json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 30_000, 'sk-test-key');

      await engine.chat('gpt-4o', []);

      const [, options] = fetchMock.mock.calls[0];
      expect(options.headers.authorization).toBe('Bearer sk-test-key');
    });

    it('omits the Authorization header entirely when no apiKey is given', async () => {
      const fetchMock = mockFetchOnce({
        json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 30_000);

      await engine.chat('gpt-4o', []);

      const [, options] = fetchMock.mock.calls[0];
      expect(options.headers.authorization).toBeUndefined();
    });

    it('throws OpenAiCompatibleError on a non-2xx response', async () => {
      mockFetchOnce({ ok: false, status: 429, text: async () => 'rate limited' });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 5000);

      await expect(engine.chat('gpt-4o', [])).rejects.toThrow(OpenAiCompatibleError);
    });

    it('throws OpenAiCompatibleError when choices[0].message.content is missing', async () => {
      mockFetchOnce({ json: async () => ({ choices: [] }) });
      const engine = createOpenAiCompatibleEngine('http://localhost:1234', 5000);

      await expect(engine.chat('gpt-4o', [])).rejects.toThrow(
        'Response missing choices[0].message.content',
      );
    });
  });
});
