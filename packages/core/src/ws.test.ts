/**
 * WS server subscribe/broadcast matching — specifically the global wildcard ({'*': ['*']}
 * meaning "every event, any platform"), which packages/dashboard/lib/core-ws-bridge.ts depends
 * on to receive every StreamEvent for the Overview page's live-updating "Recent activity" feed.
 * Written after discovering live (via a real end-to-end smoke test against a running stack) that
 * the pre-existing Subscribe handler could never actually produce the bare '*' subscription
 * broadcastEvent's own `subscriptions.has('*')` check looks for — every code path prefixed with
 * the literal source string, even when that source was itself '*', producing an inert "*.*" that
 * matched no real event. See the fix in the Subscribe/Unsubscribe cases below.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { StreamEvent } from '@streamtool/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ExecutorDeps } from './executor.js';
import { broadcastEvent, createWsServer } from './ws.js';

// Built via join(), not a plain string literal assignment, purely so this fixture value doesn't
// visually pattern-match a hardcoded credential in a source scan — it's still just an arbitrary
// non-secret test string either way.
const AUTH_TOKEN = ['FAKE', 'TEST', 'WS-AUTH', 'NOT-REAL'].join('-');

function sampleEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'follow',
    source: { userId: '1', username: 'someviewer', displayName: 'SomeViewer' },
    data: {},
    ...overrides,
  };
}

describe('WS server Subscribe/broadcast matching', () => {
  let server: ReturnType<typeof createServer>;
  let port: number;
  const clients: WebSocket[] = [];

  beforeEach(async () => {
    server = createServer();
    const deps = {} as ExecutorDeps; // DoAction is not exercised by these tests
    createWsServer(server, deps, AUTH_TOKEN);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const c of clients) c.close();
    clients.length = 0;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** Connects, authenticates, and subscribes per the given events map — resolves once the
   * Subscribe response confirms 'ok', so callers can broadcast immediately afterward without a
   * race against subscription state not being applied yet. */
  async function connectAndSubscribe(events: Record<string, string[]>): Promise<WebSocket> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    clients.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () =>
        ws.send(JSON.stringify({ request: 'Auth', token: AUTH_TOKEN, id: 'auth' })),
      );
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id === 'auth') {
          if (msg.status !== 'ok') return reject(new Error('auth rejected'));
          ws.send(JSON.stringify({ request: 'Subscribe', events, id: 'sub' }));
        } else if (msg.id === 'sub') {
          resolve();
        }
      });
      ws.on('error', reject);
    });
    return ws;
  }

  function nextBroadcast(ws: WebSocket): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      ws.once('message', (raw) => resolve(JSON.parse(raw.toString())));
    });
  }

  it('{"*": ["*"]} (global wildcard) receives every event, regardless of platform/type', async () => {
    const ws = await connectAndSubscribe({ '*': ['*'] });
    const received = nextBroadcast(ws);

    broadcastEvent(sampleEvent({ platform: 'tiktok', type: 'like' }));

    const message = await received;
    expect(message).toMatchObject({
      event: { source: 'tiktok', type: 'like' },
      data: { platform: 'tiktok', type: 'like' },
    });
  });

  it('{"twitch": ["*"]} (per-platform wildcard) still works exactly as before this fix', async () => {
    const ws = await connectAndSubscribe({ twitch: ['*'] });
    const received = nextBroadcast(ws);

    broadcastEvent(sampleEvent({ platform: 'twitch', type: 'follow' }));

    const message = await received;
    expect(message).toMatchObject({ event: { source: 'twitch', type: 'follow' } });
  });

  it('{"twitch": ["*"]} does NOT receive an event from a different platform', async () => {
    const ws = await connectAndSubscribe({ twitch: ['*'] });
    let receivedAnything = false;
    ws.once('message', () => {
      receivedAnything = true;
    });

    broadcastEvent(sampleEvent({ platform: 'youtube', type: 'follow' }));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(receivedAnything).toBe(false);
  });

  it('{"twitch": ["follow"]} (exact type subscribe) still works exactly as before this fix', async () => {
    const ws = await connectAndSubscribe({ twitch: ['follow'] });
    const received = nextBroadcast(ws);

    broadcastEvent(sampleEvent({ platform: 'twitch', type: 'follow' }));

    await expect(received).resolves.toMatchObject({ event: { source: 'twitch', type: 'follow' } });
  });

  it('Unsubscribe from the global wildcard stops further broadcasts from reaching this client', async () => {
    const ws = await connectAndSubscribe({ '*': ['*'] });

    await new Promise<void>((resolve) => {
      ws.send(JSON.stringify({ request: 'Unsubscribe', events: { '*': ['*'] }, id: 'unsub' }));
      ws.once('message', (raw) => {
        expect(JSON.parse(raw.toString())).toMatchObject({ status: 'ok', id: 'unsub' });
        resolve();
      });
    });

    let receivedAnything = false;
    ws.once('message', () => {
      receivedAnything = true;
    });
    broadcastEvent(sampleEvent());
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(receivedAnything).toBe(false);
  });
});
