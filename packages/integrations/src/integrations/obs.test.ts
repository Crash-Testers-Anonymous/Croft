/**
 * obs.ts's connection lifecycle and error surfacing — the actual scene/stream event mapping isn't
 * covered here (it's a straight passthrough of obs-websocket-js's own typed events), the focus is
 * isConnected()/lastError() staying accurate through connect failures, successful connects, and
 * drops, since those two are what the Dashboard's Integrations page now renders directly (a wrong
 * value there is a silent, hard-to-diagnose "OBS just doesn't connect" support burden).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

type Handler = (...args: unknown[]) => void;

class FakeOBSWebSocket {
  static instances: FakeOBSWebSocket[] = [];
  listeners = new Map<string, Handler[]>();
  connectMock = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  disconnectMock = vi.fn().mockResolvedValue(undefined);
  callMock = vi.fn();

  constructor() {
    FakeOBSWebSocket.instances.push(this);
  }

  connect(...args: unknown[]) {
    return this.connectMock(...args);
  }

  disconnect() {
    return this.disconnectMock();
  }

  call(...args: unknown[]) {
    return this.callMock(...args);
  }

  on(event: string, cb: Handler) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  emit(event: string, ...args: unknown[]) {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  }
}

vi.mock('obs-websocket-js', () => ({ default: FakeOBSWebSocket }));

const restores = vi.hoisted(() => ({
  list: vi.fn(async (): Promise<unknown[]> => []),
  load: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock('./obs-toy-store.js', () => ({
  restoreStore: () => ({
    load: restores.load,
    save: async () => {},
    clear: async () => {},
    list: restores.list,
  }),
}));

const { obsModule } = await import('./obs.js');

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn().mockResolvedValue(undefined),
    redis: {} as IntegrationDeps['redis'],
  };
}

function latestSocket(): FakeOBSWebSocket {
  const socket = FakeOBSWebSocket.instances.at(-1);
  if (!socket) throw new Error('no FakeOBSWebSocket instance was constructed');
  return socket;
}

beforeEach(() => {
  FakeOBSWebSocket.instances = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('obs integration', () => {
  it('reports disconnected with no error before enable()', () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    expect(instance.isConnected()).toBe(false);
    expect(instance.lastError?.()).toBeNull();
  });

  it('sets lastError to "no URL configured" when enabled with no url', async () => {
    const instance = obsModule.create(deps({}));
    await instance.enable({});
    expect(instance.isConnected()).toBe(false);
    expect(instance.lastError?.()).toBe('no URL configured');
  });

  it('becomes connected and clears lastError on a successful connect', async () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455', password: 'shh' }));
    const socket = latestSocket();
    socket.connectMock.mockResolvedValue(undefined);
    await instance.enable({});
    await vi.waitFor(() => expect(instance.isConnected()).toBe(true));
    expect(instance.lastError?.()).toBeNull();
    expect(socket.connectMock).toHaveBeenCalledWith('ws://localhost:4455', 'shh');
    await instance.disable();
  });

  it('surfaces the real error message when the connect attempt fails', async () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    const socket = latestSocket();
    socket.connectMock.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:4455'));
    await instance.enable({});
    await vi.waitFor(() => expect(instance.lastError?.()).not.toBeNull());
    expect(instance.isConnected()).toBe(false);
    expect(instance.lastError?.()).toBe('ECONNREFUSED 127.0.0.1:4455');
    await instance.disable();
  });

  it('falls back to a generic message when the connect error has an empty message', async () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    const socket = latestSocket();
    socket.connectMock.mockRejectedValue(new Error(''));
    await instance.enable({});
    await vi.waitFor(() => expect(instance.lastError?.()).not.toBeNull());
    expect(instance.lastError?.()).toBe('connection failed (no further detail from OBS)');
    await instance.disable();
  });

  it('flips to disconnected with the drop reason when ConnectionClosed fires', async () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    const socket = latestSocket();
    socket.connectMock.mockResolvedValue(undefined);
    await instance.enable({});
    await vi.waitFor(() => expect(instance.isConnected()).toBe(true));

    socket.emit('ConnectionClosed', new Error('authentication failed'));

    expect(instance.isConnected()).toBe(false);
    expect(instance.lastError?.()).toBe('authentication failed');
    await instance.disable();
  });

  it('never leaks a connected-state lastError — only reports a reason while disconnected', async () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    const socket = latestSocket();
    socket.connectMock.mockResolvedValue(undefined);
    await instance.enable({});
    await vi.waitFor(() => expect(instance.isConnected()).toBe(true));
    expect(instance.lastError?.()).toBeNull();
    await instance.disable();
  });

  describe('reconnect scheduling (regression: exponential timer pileup)', () => {
    const RECONNECT_DELAY_MS = 5000;

    afterEach(() => {
      vi.useRealTimers();
    });

    it('schedules exactly one retry even when connect() rejection AND ConnectionClosed both fire for the same failure', async () => {
      vi.useFakeTimers();
      const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
      const socket = latestSocket();
      // Mirrors obs-websocket-js's real behavior: connect() internally races on the same
      // ConnectionClosed event this module also listens to separately, so a single failure
      // fires both the connect().then() rejection handler AND the 'ConnectionClosed' listener.
      socket.connectMock.mockImplementation(() => {
        queueMicrotask(() => socket.emit('ConnectionClosed', new Error('refused')));
        return Promise.reject(new Error('refused'));
      });

      await instance.enable({});
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.connectMock).toHaveBeenCalledTimes(1);

      // If both handlers had independently scheduled a retry (the bug), two connect() calls
      // would land here instead of one, and the count would keep doubling on every subsequent
      // failure — exactly the exponential pileup observed live.
      await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
      expect(socket.connectMock).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
      expect(socket.connectMock).toHaveBeenCalledTimes(3);

      await instance.disable();
    });

    it('still reconnects on a later failure after a disable()/enable() cycle (regression: stale reconnectTimer handle)', async () => {
      vi.useFakeTimers();
      const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
      const socket = latestSocket();
      socket.connectMock.mockRejectedValue(new Error('refused'));

      await instance.enable({});
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.connectMock).toHaveBeenCalledTimes(1);

      // registry.ts's watchForConfigChanges does exactly this on every config reload — disable()
      // must not leave a stale non-null reconnectTimer handle that permanently blocks
      // scheduleReconnect()'s "already scheduled" guard on every subsequent enable().
      await instance.disable();
      await instance.enable({});
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.connectMock).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
      expect(socket.connectMock).toHaveBeenCalledTimes(3);

      await instance.disable();
    });
  });
});

describe('obs screen toys', () => {
  it('refuses when OBS is not connected, and never passes the toy to OBS as a request', async () => {
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    const result = await instance.handleCommand?.('obs.command', { action: 'ToyBarrelRoll' });
    expect(result).toEqual({ ok: false, error: 'OBS not connected' });
    expect(latestSocket().callMock).not.toHaveBeenCalled();
  });

  it('puts moved sources back as soon as it is connected', async () => {
    const transform = { alignment: 5, positionX: 1, positionY: 2, rotation: 0 };
    restores.list.mockResolvedValueOnce([{ sceneName: 'Live', sourceName: 'Cam', transform }]);
    restores.load.mockResolvedValueOnce(transform);
    const instance = obsModule.create(deps({ url: 'ws://localhost:4455' }));
    const socket = latestSocket();
    socket.connectMock.mockResolvedValue({});
    socket.callMock.mockResolvedValue({ sceneItemId: 7 });

    await instance.enable({});

    await vi.waitFor(() =>
      expect(socket.callMock).toHaveBeenCalledWith('SetSceneItemTransform', {
        sceneName: 'Live',
        sceneItemId: 7,
        sceneItemTransform: transform,
      }),
    );
    await instance.disable();
  });
});
