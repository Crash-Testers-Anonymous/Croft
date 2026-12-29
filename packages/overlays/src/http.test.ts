/**
 * Regression coverage for C9 (engineering review): requireToken used to fail OPEN when
 * OVERLAYS_TOKEN was unset — every write route (fake alerts, tip-cup config, and critically the
 * custom-overlay create/upload routes) accepted unauthenticated requests. Verified live: an
 * unauthenticated POST to /overlays/user/:name with a <script> payload got written to disk,
 * picked up by discovery.ts's fs.watch, and served back *executable* inside the streamer's OBS
 * browser source. This mirrors packages/shared/src/http-auth.test.ts's structure for the same
 * fail-closed contract SERVICE_TOKEN/CORE_WS_TOKEN already have.
 *
 * OVERLAYS_TOKEN and USER_OVERLAYS_DIR are read into module-level consts in config.ts at import
 * time, so each case that needs a different env state resets the module registry and re-imports
 * dynamically rather than mutating an already-captured value.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Database } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function fakeDb(): Database {
  return {} as unknown as Database;
}

function fakeRedis(): Redis {
  return { ping: vi.fn().mockResolvedValue('PONG') } as unknown as Redis;
}

async function bootApp() {
  const { createHttpApp } = await import('./http.js');
  const app = createHttpApp(fakeDb(), fakeRedis());
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function closeServer(server: { close: (cb: () => void) => void }) {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('overlays http auth (C9 — fail-closed OVERLAYS_TOKEN)', () => {
  const originalToken = process.env.OVERLAYS_TOKEN;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalUserOverlaysDir = process.env.USER_OVERLAYS_DIR;
  let tmpUserOverlaysDir: string;

  beforeEach(() => {
    tmpUserOverlaysDir = mkdtempSync(join(tmpdir(), 'streamtool-overlays-test-'));
    process.env.USER_OVERLAYS_DIR = tmpUserOverlaysDir;
    vi.resetModules();
  });

  afterEach(() => {
    if (originalToken === undefined) delete process.env.OVERLAYS_TOKEN;
    else process.env.OVERLAYS_TOKEN = originalToken;
    process.env.NODE_ENV = originalNodeEnv;
    if (originalUserOverlaysDir === undefined) delete process.env.USER_OVERLAYS_DIR;
    else process.env.USER_OVERLAYS_DIR = originalUserOverlaysDir;
    rmSync(tmpUserOverlaysDir, { recursive: true, force: true });
    vi.resetModules();
  });

  it('refuses to start when OVERLAYS_TOKEN is unset and NODE_ENV=production', async () => {
    delete process.env.OVERLAYS_TOKEN;
    process.env.NODE_ENV = 'production';
    const { createHttpApp } = await import('./http.js');
    expect(() => createHttpApp(fakeDb(), fakeRedis())).toThrow(/OVERLAYS_TOKEN/);
  });

  it('starts (with a warning) when OVERLAYS_TOKEN is unset outside production', async () => {
    delete process.env.OVERLAYS_TOKEN;
    process.env.NODE_ENV = 'development';
    const { createHttpApp } = await import('./http.js');
    expect(() => createHttpApp(fakeDb(), fakeRedis())).not.toThrow();
  });

  it('POST /overlays/user/:name returns 401 without a token when OVERLAYS_TOKEN is set', async () => {
    process.env.OVERLAYS_TOKEN = 'test-token';
    process.env.NODE_ENV = 'development';
    const { server, baseUrl } = await bootApp();
    try {
      const res = await fetch(`${baseUrl}/overlays/user/pwned`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ html: '<script>alert(1)</script>' }),
      });
      expect(res.status).toBe(401);
    } finally {
      await closeServer(server);
    }
  });

  it('POST /overlays/user/:name/upload returns 401 without a token when OVERLAYS_TOKEN is set', async () => {
    process.env.OVERLAYS_TOKEN = 'test-token';
    process.env.NODE_ENV = 'development';
    const { server, baseUrl } = await bootApp();
    try {
      const res = await fetch(`${baseUrl}/overlays/user/pwned/upload`, { method: 'POST' });
      expect(res.status).toBe(401);
    } finally {
      await closeServer(server);
    }
  });

  it('POST /overlays/user/:name succeeds with the correct bearer token, and rejects the wrong one', async () => {
    process.env.OVERLAYS_TOKEN = 'test-token';
    process.env.NODE_ENV = 'development';
    const { server, baseUrl } = await bootApp();
    try {
      const wrong = await fetch(`${baseUrl}/overlays/user/legit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer nope' },
        body: JSON.stringify({ html: '<p>hi</p>' }),
      });
      expect(wrong.status).toBe(401);

      const correct = await fetch(`${baseUrl}/overlays/user/legit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
        body: JSON.stringify({ html: '<p>hi</p>' }),
      });
      expect(correct.status).toBe(201);
    } finally {
      await closeServer(server);
    }
  });

  it('POST /overlays/user/:name/upload with a traversal name and no files does not delete outside USER_OVERLAYS_DIR', async () => {
    process.env.OVERLAYS_TOKEN = 'test-token';
    process.env.NODE_ENV = 'development';
    // A sibling of the user-overlays dir: join(USER_OVERLAYS_DIR, '../<victim>') resolves here.
    const victimDir = mkdtempSync(join(tmpdir(), 'streamtool-overlays-victim-'));
    writeFileSync(join(victimDir, 'keep.txt'), 'keep');
    const traversalName = encodeURIComponent(`../${basename(victimDir)}`);
    const { server, baseUrl } = await bootApp();
    try {
      const res = await fetch(`${baseUrl}/overlays/user/${traversalName}/upload`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: new FormData(), // multipart with zero file parts — multer never runs destination()
      });
      expect(res.status).toBe(400);
      expect(existsSync(join(victimDir, 'keep.txt'))).toBe(true);
    } finally {
      await closeServer(server);
      rmSync(victimDir, { recursive: true, force: true });
    }
  });

  it('POST /overlays/user/:name/upload without index.html keeps the existing overlay on disk', async () => {
    process.env.OVERLAYS_TOKEN = 'test-token';
    process.env.NODE_ENV = 'development';
    const existing = join(tmpUserOverlaysDir, 'legit');
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, 'index.html'), '<p>hi</p>');
    const form = new FormData();
    form.append('files', new Blob(['body{}'], { type: 'text/css' }), 'style.css');
    const { server, baseUrl } = await bootApp();
    try {
      const res = await fetch(`${baseUrl}/overlays/user/legit/upload`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
        body: form,
      });
      expect(res.status).toBe(415);
      expect(existsSync(join(existing, 'index.html'))).toBe(true);
      expect(existsSync(join(existing, 'style.css'))).toBe(false);
    } finally {
      await closeServer(server);
    }
  });
});

describe('theme', () => {
  const page = async (url: string) => {
    vi.resetModules();
    const { server, baseUrl } = await bootApp();
    try {
      const res = await fetch(`${baseUrl}${url}`);
      return { html: await res.text(), frame: res.headers.get('x-frame-options') };
    } finally {
      await closeServer(server);
    }
  };

  afterEach(() => {
    vi.doUnmock('./theme.js');
    vi.doUnmock('./discovery.js');
  });

  it("gives every overlay the host's colours, before its own styles", async () => {
    vi.doMock('./theme.js', () => ({
      currentTheme: () => ({ primary: '#123456' }),
      refreshTheme: vi.fn(),
    }));
    const { html, frame } = await page('/overlays/boss');
    expect(html).toContain('--croft-primary:#123456');
    expect(html).toContain('"primary":"#123456"');
    expect(html.indexOf('--croft-primary:')).toBeLessThan(html.indexOf('style.css'));
    expect(frame).toBe('DENY');
  });

  it('lets only our own pages show a custom overlay, as the background of the screens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'streamtool-theme-test-'));
    const entry = join(dir, 'index.html');
    writeFileSync(entry, '<html><head></head><body>mine</body></html>');
    vi.doMock('./discovery.js', async (original) => ({
      ...(await original<typeof import('./discovery.js')>()),
      getUserOverlay: () => ({ name: 'mine', type: 'user', dir, entry, hasAssets: true }),
    }));
    const { html, frame } = await page('/overlays/user/mine');
    expect(html).toContain('mine</body>');
    expect(html).toContain('--croft-primary:');
    expect(frame).toBe('SAMEORIGIN');
    rmSync(dir, { recursive: true });
  });
});
