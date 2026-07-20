/**
 * tits.ts's inbound message handling: a well-formed "tip/donation" message
 * from T.I.T.S.'s local websocket gets published as a `donation`
 * StreamEvent, and malformed/unexpected messages are ignored rather than
 * crashing the integration. Mocks `ws`'s WebSocket entirely — this never
 * opens a real socket, it only exercises the integration's own message
 * handling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

type Handler = (...args: unknown[]) => void;

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  listeners = new Map<string, Handler[]>();
  closed = false;

  constructor(
    public url: string,
    public opts?: unknown,
  ) {
    FakeWebSocket.instances.push(this);
  }

  on(event: string, cb: Handler) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
    return this;
  }

  emit(event: string, ...args: unknown[]) {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  }

  close() {
    this.closed = true;
  }
}

vi.mock('ws', () => ({ WebSocket: FakeWebSocket }));

const { titsModule } = await import('./tits.js');

function deps(
  config: Record<string, unknown>,
): IntegrationDeps & { publish: ReturnType<typeof vi.fn> } {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn().mockResolvedValue(undefined),
    redis: {} as IntegrationDeps['redis'],
  };
}

function latestSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances.at(-1);
  if (!socket) throw new Error('no FakeWebSocket instance was constructed');
  return socket;
}

function send(socket: FakeWebSocket, payload: unknown) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  socket.emit('message', Buffer.from(raw));
}

describe('tits integration (local websocket, best-effort donation event parsing)', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('publishes a donation StreamEvent for a well-formed tip event', async () => {
    const d = deps({ url: 'ws://localhost:24051' });
    const instance = titsModule.create(d);
    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');
    expect(instance.isConnected()).toBe(true);

    send(socket, {
      type: 'tip',
      data: { name: 'generous_viewer', amount: 5, message: 'take my money' },
    });

    expect(d.publish).toHaveBeenCalledTimes(1);
    const event = d.publish.mock.calls[0][0];
    expect(event.platform).toBe('tits');
    expect(event.type).toBe('donation');
    expect(event.source.username).toBe('generous_viewer');
    expect(event.data.amount).toBe(5);
    expect(event.data.message).toBe('take my money');

    await instance.disable();
  });

  it('falls back to plausible field-name variants when the exact shape differs', async () => {
    const d = deps({});
    const instance = titsModule.create(d);
    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');

    send(socket, { event: 'donation_alert', username: 'other_viewer', value: 12.5 });

    expect(d.publish).toHaveBeenCalledTimes(1);
    const event = d.publish.mock.calls[0][0];
    expect(event.source.username).toBe('other_viewer');
    expect(event.data.amount).toBe(12.5);

    await instance.disable();
  });

  it('ignores messages that are not JSON without crashing', async () => {
    const d = deps({});
    const instance = titsModule.create(d);
    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');

    expect(() => send(socket, 'not json at all {{{')).not.toThrow();
    expect(d.publish).not.toHaveBeenCalled();

    await instance.disable();
  });

  it('ignores well-formed JSON that is not a recognized event type', async () => {
    const d = deps({});
    const instance = titsModule.create(d);
    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');

    send(socket, { type: 'heartbeat', data: { ok: true } });

    expect(d.publish).not.toHaveBeenCalled();

    await instance.disable();
  });

  it('ignores a JSON array or primitive payload without crashing', async () => {
    const d = deps({});
    const instance = titsModule.create(d);
    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');

    expect(() => send(socket, [1, 2, 3])).not.toThrow();
    expect(() => send(socket, 'just a string')).not.toThrow();
    expect(d.publish).not.toHaveBeenCalled();

    await instance.disable();
  });

  it('defaults amount/message to undefined when totally absent, rather than throwing', async () => {
    const d = deps({});
    const instance = titsModule.create(d);
    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');

    send(socket, { type: 'tip' });

    expect(d.publish).toHaveBeenCalledTimes(1);
    const event = d.publish.mock.calls[0][0];
    expect(event.source.username).toBe('unknown');
    expect(event.data.amount).toBeUndefined();
    expect(event.data.message).toBeUndefined();

    await instance.disable();
  });

  it('reports disconnected before enable() and after disable()', async () => {
    const d = deps({});
    const instance = titsModule.create(d);
    expect(instance.isConnected()).toBe(false);

    await instance.enable({});
    const socket = latestSocket();
    socket.emit('open');
    expect(instance.isConnected()).toBe(true);

    await instance.disable();
    expect(instance.isConnected()).toBe(false);
    expect(socket.closed).toBe(true);
  });
});
