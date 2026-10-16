/**
 * Coverage for core-ws-bridge.ts's connect/auth/subscribe handshake, event/status fan-out via the
 * shared EventEmitter bus, and idempotent start/backoff-reconnect scheduling. Mocks the `ws`
 * package (same FakeWebSocket-over-EventEmitter approach as
 * packages/integrations/src/integrations/crowdcontrol.test.ts) so no real socket/network is used.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWebSocket extends EventEmitter {
  static instances: FakeWebSocket[] = [];
  sent: string[] = [];
  closed = false;

  constructor(public url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.emit('close');
  }
}

vi.mock('ws', () => ({ default: FakeWebSocket }));
vi.mock('@streamtool/shared', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

function latestSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (!socket) throw new Error('no FakeWebSocket instance was created');
  return socket;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  process.env.CORE_WS_TOKEN = 'test-token';
  process.env.CORE_URL = 'http://core-test:4000';
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.CORE_WS_TOKEN;
  delete process.env.CORE_URL;
});

describe('ensureCoreWsBridgeStarted', () => {
  it('does nothing when CORE_WS_TOKEN is not configured', async () => {
    delete process.env.CORE_WS_TOKEN;
    const { ensureCoreWsBridgeStarted } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('opens exactly one connection derived from CORE_URL, even across repeated calls', async () => {
    const { ensureCoreWsBridgeStarted } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    ensureCoreWsBridgeStarted();
    ensureCoreWsBridgeStarted();
    expect(FakeWebSocket.instances).toHaveLength(1);
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    expect(latestSocket().url).toBe('ws://core-test:4000/ws');
  });
});

describe('auth/subscribe handshake', () => {
  it('sends an Auth request on open, then a Subscribe-all request once auth succeeds', async () => {
    const { ensureCoreWsBridgeStarted } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const socket = latestSocket();

    socket.emit('open');
    expect(JSON.parse(socket.sent[0])).toEqual({
      request: 'Auth',
      token: 'test-token',
      id: 'auth',
    });

    socket.emit('message', Buffer.from(JSON.stringify({ id: 'auth', status: 'ok' })));
    expect(JSON.parse(socket.sent[1])).toEqual({
      request: 'Subscribe',
      events: { '*': ['*'] },
      id: 'sub',
    });
  });

  it('marks status connected only after a successful auth', async () => {
    const { ensureCoreWsBridgeStarted, currentCoreWsStatus } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const socket = latestSocket();
    expect(currentCoreWsStatus()).toBe('disconnected');

    socket.emit('message', Buffer.from(JSON.stringify({ id: 'auth', status: 'ok' })));
    expect(currentCoreWsStatus()).toBe('connected');
  });

  it('closes the socket and stays disconnected when auth is rejected', async () => {
    const { ensureCoreWsBridgeStarted, currentCoreWsStatus } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const socket = latestSocket();

    socket.emit('message', Buffer.from(JSON.stringify({ id: 'auth', status: 'error' })));
    expect(socket.closed).toBe(true);
    expect(currentCoreWsStatus()).toBe('disconnected');
  });

  it('ignores unparseable messages without throwing', async () => {
    const { ensureCoreWsBridgeStarted } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const socket = latestSocket();

    expect(() => socket.emit('message', Buffer.from('not json'))).not.toThrow();
  });
});

describe('event/status fan-out', () => {
  it('emits onCoreEvent listeners for every message carrying a data field', async () => {
    const { ensureCoreWsBridgeStarted, onCoreEvent } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const socket = latestSocket();
    const received: unknown[] = [];
    const unsubscribe = onCoreEvent((event) => received.push(event));

    socket.emit('message', Buffer.from(JSON.stringify({ data: { type: 'chat.message' } })));
    expect(received).toEqual([{ type: 'chat.message' }]);

    unsubscribe();
    socket.emit('message', Buffer.from(JSON.stringify({ data: { type: 'follow' } })));
    expect(received).toHaveLength(1); // no longer subscribed
  });

  it('emits onCoreWsStatus "connected" then "disconnected" across the auth/close lifecycle', async () => {
    const { ensureCoreWsBridgeStarted, onCoreWsStatus } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const socket = latestSocket();
    const statuses: string[] = [];
    onCoreWsStatus((status) => statuses.push(status));

    socket.emit('message', Buffer.from(JSON.stringify({ id: 'auth', status: 'ok' })));
    socket.emit('close');

    expect(statuses).toEqual(['connected', 'disconnected']);
  });
});

describe('reconnect backoff', () => {
  it('schedules a reconnect after close and opens a new socket after the delay elapses', async () => {
    const { ensureCoreWsBridgeStarted } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    const firstSocket = latestSocket();

    firstSocket.emit('close');
    expect(FakeWebSocket.instances).toHaveLength(1); // not yet reconnected

    await vi.advanceTimersByTimeAsync(1000); // first backoff delay
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('resets the backoff to the shortest delay again after a fully successful reconnect', async () => {
    const { ensureCoreWsBridgeStarted } = await import('./core-ws-bridge');
    ensureCoreWsBridgeStarted();
    latestSocket().emit('close'); // 1st failure -> next delay 1000ms
    await vi.advanceTimersByTimeAsync(1000);
    latestSocket().emit('close'); // 2nd failure -> next delay 2000ms
    await vi.advanceTimersByTimeAsync(2000);
    // Successful auth resets backoff counter to 0.
    latestSocket().emit('message', Buffer.from(JSON.stringify({ id: 'auth', status: 'ok' })));
    latestSocket().emit('close'); // should now use the shortest delay again (1000ms), not 5000ms
    const before = FakeWebSocket.instances.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeWebSocket.instances.length).toBe(before + 1);
  });
});
