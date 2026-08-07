/**
 * Coverage for the dashboard's core-service HTTP client: auth header injection, the GET-only
 * single-retry policy (a non-GET or an already-answered CoreApiError must NOT be retried — see
 * core.ts's own comment on why a double-fired mutation is worse than a failed one), timeout, and
 * 204/empty-body handling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalFetch = global.fetch;

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

describe('core http client', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.CORE_URL;
    delete process.env.SERVICE_TOKEN;
  });

  it('GETs a JSON body and returns it parsed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: 1 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.get('/actions')).resolves.toEqual({ id: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://core:4000/actions');
    expect(init.method).toBeUndefined();
  });

  it('sends the authorization header only when SERVICE_TOKEN is set', async () => {
    process.env.SERVICE_TOKEN = 'sekret';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await core.get('/health');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.authorization).toBe('Bearer sekret');
  });

  it('omits the authorization header when SERVICE_TOKEN is unset', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await core.get('/health');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.authorization).toBeUndefined();
  });

  it('respects CORE_URL for the request base', async () => {
    process.env.CORE_URL = 'http://custom-core:9999';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await core.get('/ready');
    expect(fetchMock.mock.calls[0][0]).toBe('http://custom-core:9999/ready');
  });

  it('POST/PUT serialize the body as JSON and set the method', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await core.post('/actions', { name: 'foo' });
    const [, postInit] = fetchMock.mock.calls[0];
    expect(postInit.method).toBe('POST');
    expect(postInit.body).toBe(JSON.stringify({ name: 'foo' }));

    await core.put('/actions/1', { name: 'bar' });
    const [, putInit] = fetchMock.mock.calls[1];
    expect(putInit.method).toBe('PUT');
    expect(putInit.body).toBe(JSON.stringify({ name: 'bar' }));
  });

  it('POST with no body sends undefined body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await core.post('/actions/1/test-fire');
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
  });

  it('DELETE sets the method and returns undefined for a 204', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.del('/actions/1')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
  });

  it('throws CoreApiError with the response body text on a non-ok response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('boom', { status: 500, statusText: 'Internal Error' }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core, CoreApiError } = await import('./core');

    await expect(core.get('/actions')).rejects.toMatchObject({
      status: 500,
      message: 'boom',
    });
    await expect(core.get('/actions')).rejects.toBeInstanceOf(CoreApiError);
  });

  it('falls back to statusText when the error response body is empty', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('', { status: 404, statusText: 'Not Found' }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.get('/actions/999')).rejects.toMatchObject({
      status: 404,
      message: 'Not Found',
    });
  });

  it('retries a GET exactly once on a network/timeout failure, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.get('/actions')).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a GET a second time — two consecutive network failures both propagate', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('down'));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.get('/actions')).rejects.toThrow('down');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never retries a POST/mutation on a network failure (would risk double-applying it)', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network blip'));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.post('/actions', { name: 'x' })).rejects.toThrow('network blip');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never retries a GET that got a real (non-network) CoreApiError response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('server error', { status: 503, statusText: 'Unavailable' }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { core } = await import('./core');

    await expect(core.get('/actions')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('coreUrl() builds an absolute URL from CORE_URL and the given path', async () => {
    process.env.CORE_URL = 'http://core-svc:4000';
    const { coreUrl } = await import('./core');
    expect(coreUrl('/health')).toBe('http://core-svc:4000/health');
  });
});
