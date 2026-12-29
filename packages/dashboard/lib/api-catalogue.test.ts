import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { callRoute, findRoutes, ROUTES, withoutSecrets } from './api-catalogue';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('CORE_URL', 'http://core:4000');
  vi.stubEnv('SERVICE_TOKEN', 'service-secret');
});
afterEach(() => vi.unstubAllEnvs());

it('knows the routes of the services as they know them', () => {
  const has = (service: string, method: string, path: string) =>
    ROUTES.some((r) => r.service === service && r.method === method && r.path === path);
  expect(has('core', 'POST', '/stream/title')).toBe(true);
  expect(has('overlays', 'POST', '/overlays/settings/{overlay}')).toBe(true);
  expect(new Set(ROUTES.map((r) => r.service))).toEqual(new Set(['core', 'overlays', 'tts', 'ai']));
  expect(findRoutes('stream title')[0].path).toBe('/stream/title');
});

it('calls a known route with the token of its service', async () => {
  await callRoute({ service: 'core', method: 'GET', path: '/actions/12/steps' }, true);
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe('http://core:4000/actions/12/steps');
  expect(init.headers.authorization).toBe('Bearer service-secret');
});

it('changes nothing with a token that can only read', async () => {
  const call = { service: 'core', method: 'post', path: '/stream/title', body: { title: 'x' } };
  await expect(callRoute(call, true)).rejects.toThrow(/only read/);
  expect(fetchMock).not.toHaveBeenCalled();
  await callRoute(call, false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('goes nowhere but to a route it knows', async () => {
  for (const path of [
    '//evil.example/actions',
    'http://evil.example/actions',
    '/actions/../../secret',
    '/actions/%2e%2e/nope',
    '/nope',
  ]) {
    await expect(callRoute({ service: 'core', method: 'GET', path }, false)).rejects.toThrow();
  }
  await expect(
    callRoute({ service: 'twitch', method: 'GET', path: '/clips' }, false),
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('hides what is secret in an answer', async () => {
  fetchMock.mockImplementation(async () =>
    Response.json([
      {
        name: 'a',
        apiToken: 'abc',
        nested: { clientSecret: 'x', url: 'http://o/x?token=abc&y=1' },
      },
    ]),
  );
  const { body } = await callRoute({ service: 'core', method: 'GET', path: '/actions' }, true);
  expect(body).not.toContain('abc');
  expect(withoutSecrets({ tokenCount: 3, password: '' })).toEqual({ tokenCount: 3, password: '' });
});
