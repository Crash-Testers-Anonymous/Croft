import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleStreamEvent } from './events.js';
import { createFlags, type Flags } from './flags.js';
import * as moderation from './moderation.js';
import * as repo from './repo.js';
import type { RespondDeps } from './respond.js';
import { fakeEvent, fakePersona } from './test-helpers.js';

// A Flipt v2 snapshot as /client/v2/environments/{env}/namespaces/{ns}/snapshot returns it.
const snapshot = (enabled: boolean, key = 'demo') => ({
  namespace: { key: 'croft' },
  flags: [{ key, name: key, enabled, type: 'BOOLEAN_FLAG_TYPE', rules: [], rollouts: [] }],
  digest: String(enabled),
});

let server: Server | undefined;
let flags: Flags | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  flags?.close();
  server?.close();
  flags = server = undefined;
});

async function fakeFlipt(
  state: { enabled: boolean; key?: string },
  requests: { url?: string; auth?: string }[],
) {
  server = createServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json', etag: String(state.enabled) });
    res.end(JSON.stringify(snapshot(state.enabled, state.key)));
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('createFlags', () => {
  it('answers the fallback when Flipt is not configured', async () => {
    flags = await createFlags({}, () => {});
    expect(flags.bool('demo', false)).toBe(false);
    expect(flags.bool('demo', true)).toBe(true);
  });

  it('starts and answers the fallback when Flipt is unreachable', async () => {
    const logs: string[] = [];
    const started = Date.now();
    flags = await createFlags({ FLIPT_URL: 'http://127.0.0.1:1' }, (m) => logs.push(m));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(flags.bool('demo', false)).toBe(false);
    expect(flags.bool('demo', false)).toBe(false);
    expect(flags.bool('demo', true)).toBe(true);
    expect(logs).toHaveLength(1);
  });

  it('connects once a Flipt that was down at startup answers', async () => {
    const state = { enabled: true };
    const url = await fakeFlipt(state, []);
    await new Promise<void>((done) => server?.close(() => done()));
    const port = new URL(url).port;
    const logs: string[] = [];
    flags = await createFlags({ FLIPT_URL: url, FLIPT_UPDATE_INTERVAL: '1' }, (m) => logs.push(m));
    expect(flags.bool('demo', false)).toBe(false);
    await new Promise<void>((done) => server?.listen(Number(port), '127.0.0.1', done));
    await expect
      .poll(() => flags?.bool('demo', false), { timeout: 4000, interval: 100 })
      .toBe(true);
    expect(logs.at(-1)).toContain('connected');
  });

  it('reads the environment-scoped snapshot and picks up a switch without a restart', async () => {
    const state = { enabled: true };
    const requests: { url?: string; auth?: string }[] = [];
    const url = await fakeFlipt(state, requests);
    flags = await createFlags(
      {
        FLIPT_URL: url,
        FLIPT_ENVIRONMENT: 'staging',
        FLIPT_CLIENT_TOKEN: 't0k',
        FLIPT_UPDATE_INTERVAL: '1',
      },
      () => {},
    );
    expect(requests[0]).toEqual({
      url: '/client/v2/environments/staging/namespaces/croft/snapshot',
      auth: 'Bearer t0k',
    });
    expect(flags.bool('demo', false)).toBe(true);
    expect(flags.bool('missing', false)).toBe(false);
    expect(flags.bool('missing', true)).toBe(true);

    state.enabled = false;
    await expect
      .poll(() => flags?.bool('demo', true), { timeout: 4000, interval: 100 })
      .toBe(false);

    // Flipt goes away: the last known state stays in use.
    server?.close();
    server?.closeAllConnections();
    await new Promise((r) => setTimeout(r, 1500));
    expect(flags.bool('demo', true)).toBe(false);
  });
});

describe('ops-ai-moderation-pause', () => {
  it('pauses AI moderation-assist while switched on, without a restart', async () => {
    const persona = fakePersona({ triggerConfig: { moderationAssist: true } });
    vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([persona]);
    const moderate = vi.spyOn(moderation, 'runModerationAssist').mockResolvedValue();
    const state = { enabled: false, key: 'ops-ai-moderation-pause' };
    const url = await fakeFlipt(state, []);
    flags = await createFlags({ FLIPT_URL: url, FLIPT_UPDATE_INTERVAL: '1' }, () => {});
    const deps = { db: {}, publisher: {} as Redis } as RespondDeps;
    const chat = async () => {
      moderate.mockClear();
      await handleStreamEvent(deps, fakeEvent({ type: 'chat.message' }), 's', flags);
      return moderate.mock.calls.length;
    };

    expect(await chat()).toBe(1);
    state.enabled = true;
    await expect.poll(chat, { timeout: 4000, interval: 100 }).toBe(0);
    state.enabled = false;
    await expect.poll(chat, { timeout: 4000, interval: 100 }).toBe(1);
  });
});
