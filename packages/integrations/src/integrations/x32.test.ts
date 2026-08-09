/**
 * x32.ts's command → OSC address/args mapping, per-mixer targeting (the two-console case this was
 * built for), and connection lifecycle. Mocks the `osc` package's UDPPort — never opens a real
 * socket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

type Handler = (...args: unknown[]) => void;

class FakeUDPPort {
  static instances: FakeUDPPort[] = [];
  listeners = new Map<string, Handler[]>();
  sendMock = vi.fn();
  closeMock = vi.fn();

  constructor(public opts: unknown) {
    FakeUDPPort.instances.push(this);
  }

  on(event: string, cb: Handler) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  once(event: string, cb: Handler) {
    this.on(event, cb);
  }

  emit(event: string, ...args: unknown[]) {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  }

  open() {
    queueMicrotask(() => this.emit('ready'));
  }

  close() {
    this.closeMock();
  }

  send(...args: unknown[]) {
    this.sendMock(...args);
  }
}

vi.mock('osc', () => ({ default: { UDPPort: FakeUDPPort } }));

const { x32Module } = await import('./x32.js');

const TWO_MIXERS = [
  { name: 'fob', host: '192.168.1.50', port: 10023 },
  { name: 'stream', host: '192.168.1.51' }, // no port — exercises the DEFAULT_PORT fallback
];

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn().mockResolvedValue(undefined),
    redis: {} as IntegrationDeps['redis'],
  };
}

function latestPort(): FakeUDPPort {
  const port = FakeUDPPort.instances.at(-1);
  if (!port) throw new Error('no FakeUDPPort instance was constructed');
  return port;
}

beforeEach(() => {
  FakeUDPPort.instances = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function enabled(mixers: Record<string, unknown>[] = TWO_MIXERS) {
  const instance = x32Module.create(deps({ mixers }));
  await instance.enable({});
  return instance;
}

describe('x32 integration', () => {
  it('reports disconnected and never opens a socket with no mixers configured', async () => {
    const instance = x32Module.create(deps({}));
    await instance.enable({});
    expect(instance.isConnected()).toBe(false);
    expect(FakeUDPPort.instances).toHaveLength(0);
  });

  it('opens one shared send-only socket for both configured mixers', async () => {
    const instance = await enabled();
    expect(instance.isConnected()).toBe(true);
    expect(FakeUDPPort.instances).toHaveLength(1);
  });

  it('rejects a command targeting an unconfigured mixer name', async () => {
    const instance = await enabled();
    const result = await instance.handleCommand?.('x32.command', {
      mixer: 'nope',
      action: 'MainMute',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toContain('nope');
  });

  it('routes ChannelMute to the correct mixer host/port, zero-padding the channel', async () => {
    const instance = await enabled();
    const result = await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'ChannelMute',
      channel: 4,
    });
    expect(result).toEqual({ ok: true });
    expect(latestPort().sendMock).toHaveBeenCalledWith(
      { address: '/ch/04/mix/on', args: [{ type: 'i', value: 0 }] },
      '192.168.1.50',
      10023,
    );
  });

  it('falls back to the default X32 port (10023) when a mixer omits one', async () => {
    const instance = await enabled();
    await instance.handleCommand?.('x32.command', {
      mixer: 'stream',
      action: 'ChannelUnmute',
      channel: 12,
    });
    expect(latestPort().sendMock).toHaveBeenCalledWith(
      { address: '/ch/12/mix/on', args: [{ type: 'i', value: 1 }] },
      '192.168.1.51',
      10023,
    );
  });

  it('rejects a channel number outside 1-32', async () => {
    const instance = await enabled();
    const result = await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'ChannelMute',
      channel: 33,
    });
    expect(result?.ok).toBe(false);
  });

  it('sends ChannelFader as a float, rejecting out-of-range levels', async () => {
    const instance = await enabled();
    await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'ChannelFader',
      channel: 1,
      level: 0.75,
    });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/ch/01/mix/fader', args: [{ type: 'f', value: 0.75 }] },
      '192.168.1.50',
      10023,
    );

    const bad = await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'ChannelFader',
      channel: 1,
      level: 1.5,
    });
    expect(bad?.ok).toBe(false);
  });

  it('maps MainMute/MainUnmute/MainFader to /main/st/mix', async () => {
    const instance = await enabled();
    await instance.handleCommand?.('x32.command', { mixer: 'fob', action: 'MainMute' });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/main/st/mix/on', args: [{ type: 'i', value: 0 }] },
      '192.168.1.50',
      10023,
    );
    await instance.handleCommand?.('x32.command', { mixer: 'fob', action: 'MainUnmute' });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/main/st/mix/on', args: [{ type: 'i', value: 1 }] },
      '192.168.1.50',
      10023,
    );
    await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'MainFader',
      level: 0.5,
    });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/main/st/mix/fader', args: [{ type: 'f', value: 0.5 }] },
      '192.168.1.50',
      10023,
    );
  });

  it('maps SceneRecall/CueRecall/SnippetRecall to their -action addresses with bounds checks', async () => {
    const instance = await enabled();
    await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'SceneRecall',
      index: 12,
    });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/-action/goscene', args: [{ type: 'i', value: 12 }] },
      '192.168.1.50',
      10023,
    );
    await instance.handleCommand?.('x32.command', { mixer: 'fob', action: 'CueRecall', index: 3 });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/-action/gocue', args: [{ type: 'i', value: 3 }] },
      '192.168.1.50',
      10023,
    );
    await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'SnippetRecall',
      index: 63,
    });
    expect(latestPort().sendMock).toHaveBeenLastCalledWith(
      { address: '/-action/gosnippet', args: [{ type: 'i', value: 63 }] },
      '192.168.1.50',
      10023,
    );

    const badScene = await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'SceneRecall',
      index: 100,
    });
    expect(badScene?.ok).toBe(false);
    const badSnippet = await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'SnippetRecall',
      index: 64,
    });
    expect(badSnippet?.ok).toBe(false);
  });

  it('rejects an unrecognized action', async () => {
    const instance = await enabled();
    const result = await instance.handleCommand?.('x32.command', {
      mixer: 'fob',
      action: 'NotReal',
    });
    expect(result?.ok).toBe(false);
  });

  it('closes the socket and reports disconnected on disable()', async () => {
    const instance = await enabled();
    await instance.disable();
    expect(instance.isConnected()).toBe(false);
    expect(latestPort().closeMock).toHaveBeenCalled();
  });
});
