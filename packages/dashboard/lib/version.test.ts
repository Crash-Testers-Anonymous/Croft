import { beforeEach, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
const answer = (tag: string) => ({ ok: true, json: async () => ({ tag_name: tag }) });

async function status(version: string, env: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubEnv('CROFT_VERSION', version);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const { versionStatus } = await import('./version');
  versionStatus(); // the first page starts the question and does not wait for it
  await vi.waitFor(() => expect(fetchMock.mock.results.length).toBe(fetchMock.mock.calls.length));
  await new Promise((done) => setTimeout(done, 0));
  return versionStatus();
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.unstubAllEnvs();
});

it('tells of a newer release, compared by number and not by letter', async () => {
  fetchMock.mockResolvedValue(answer('v0.10.0'));
  expect(await status('v0.9.3')).toEqual({ current: 'v0.9.3', update: 'v0.10.0' });
  expect(await status('v0.10.0')).toEqual({ current: 'v0.10.0', update: null });
  expect(await status('v0.11.0')).toEqual({ current: 'v0.11.0', update: null });
});

it('asks once for many pages', async () => {
  fetchMock.mockResolvedValue(answer('v1.0.0'));
  await status('v0.9.3');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('shows the version and nothing else when GitHub does not answer', async () => {
  fetchMock.mockRejectedValue(new Error('offline'));
  expect(await status('v0.9.3')).toEqual({ current: 'v0.9.3', update: null });
  fetchMock.mockResolvedValue(answer('something else'));
  expect(await status('v0.9.3')).toEqual({ current: 'v0.9.3', update: null });
});

it('does not ask for an own build, or when switched off', async () => {
  expect(await status('')).toEqual({ current: 'own build', update: null });
  expect(await status('v0.9.3', { UPDATE_CHECK: 'false' })).toEqual({
    current: 'v0.9.3',
    update: null,
  });
  expect(fetchMock).not.toHaveBeenCalled();
});
