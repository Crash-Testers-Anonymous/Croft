/** What a website on another origin gets: the command list beside the dashboard, and CORS. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const site = 'https://www.example.com';
vi.hoisted(() => {
  process.env.PUBLIC_API_ORIGINS = 'https://www.example.com';
  process.env.PUBLIC_API_ALLOW_EXTENSION_FRAMING = 'false';
});
const core = vi.hoisted(() => ({ getCommands: vi.fn(), getStore: vi.fn() }));
vi.mock('./coreClient.js', async (original) => ({ ...(await original<object>()), coreApi: core }));
const { createHttpApp } = await import('./http.js');

let server: Server;
let base: string;
beforeAll(async () => {
  server = createHttpApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe('the chat command list', () => {
  it('is the same at /commands and /chat-commands', async () => {
    core.getCommands.mockResolvedValue([{ command: 'discord', enabled: true }]);
    for (const path of ['/commands', '/chat-commands']) {
      const res = await fetch(base + path);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([{ command: 'discord', enabled: true }]);
    }
  });
});

describe('CORS', () => {
  const preflight = (origin: string) =>
    fetch(`${base}/store`, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'POST' },
    });

  it('answers the preflight of the configured website, by name', async () => {
    const res = await preflight(site);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(site);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('access-control-allow-headers')).toContain('content-type');
    expect(res.headers.get('vary')).toMatch(/origin/i);
  });
  it.each(['https://evil.example', 'https://www.example.com.evil.example', 'null'])(
    'allows nothing to %s, and never a wildcard',
    async (origin) => {
      core.getStore.mockResolvedValue([]);
      for (const res of [
        await preflight(origin),
        await fetch(`${base}/store`, { headers: { origin } }),
      ]) {
        expect(res.headers.get('access-control-allow-origin')).toBeNull();
        expect(res.headers.get('access-control-allow-credentials')).toBeNull();
      }
    },
  );
});
