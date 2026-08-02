/**
 * minecraft.ts's handleCommand behavior and connection lifecycle. Mocks the
 * `rcon-client` package entirely — no real TCP connection, same approach as
 * crowdcontrol.test.ts's `vi.mock('ws', ...)` but for this integration's
 * dependency instead.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

class FakeRcon extends EventEmitter {
  static instances: FakeRcon[] = [];
  static connectImpl: (opts: {
    host: string;
    port?: number;
    password: string;
  }) => Promise<FakeRcon> = async (opts) => {
    const instance = new FakeRcon(opts);
    FakeRcon.instances.push(instance);
    return instance;
  };

  ended = false;
  sentCommands: string[] = [];
  sendImpl: (command: string) => Promise<string> = async (command) => {
    this.sentCommands.push(command);
    return `ok: ${command}`;
  };

  constructor(public opts: { host: string; port?: number; password: string }) {
    super();
  }

  send(command: string) {
    return this.sendImpl(command);
  }

  async end() {
    this.ended = true;
    this.emit('end');
  }
}

vi.mock('rcon-client', () => ({
  Rcon: {
    connect: (opts: { host: string; port?: number; password: string }) =>
      FakeRcon.connectImpl(opts),
  },
}));

const { minecraftModule } = await import('./minecraft.js');

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn(),
    redis: {} as IntegrationDeps['redis'],
  };
}

function latestRcon(): FakeRcon {
  const instance = FakeRcon.instances.at(-1);
  if (!instance) throw new Error('no FakeRcon instance was constructed');
  return instance;
}

describe('minecraft integration (RCON command dispatch)', () => {
  beforeEach(() => {
    FakeRcon.instances = [];
    FakeRcon.connectImpl = async (opts) => {
      const instance = new FakeRcon(opts);
      FakeRcon.instances.push(instance);
      return instance;
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not connect when host/password are not configured', async () => {
    const instance = minecraftModule.create(deps({}));
    await instance.enable({});
    expect(FakeRcon.instances).toHaveLength(0);
    expect(instance.isConnected()).toBe(false);
  });

  it('connects with the configured host/port/password on enable()', async () => {
    const instance = minecraftModule.create(
      deps({ host: '10.0.0.5', port: 25580, password: 'secret' }),
    );
    await instance.enable({});
    // connect() is async — flush microtasks so the mocked promise resolves.
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeRcon.instances).toHaveLength(1);
    expect(FakeRcon.instances[0].opts).toEqual({
      host: '10.0.0.5',
      port: 25580,
      password: 'secret',
    });
    expect(instance.isConnected()).toBe(true);
  });

  it("defaults to Minecraft's default RCON port 25575 when none is configured", async () => {
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeRcon.instances[0].opts.port).toBe(25575);
  });

  it('dispatches a command via handleCommand and returns the RCON response', async () => {
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    await Promise.resolve();
    await Promise.resolve();

    const result = await instance.handleCommand?.('minecraft.command', {
      command: 'say Hello from stream chat!',
    });

    expect(result).toEqual({ ok: true, output: 'ok: say Hello from stream chat!' });
    expect(latestRcon().sentCommands).toEqual(['say Hello from stream chat!']);
  });

  it('returns an error from handleCommand when no command is given', async () => {
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    await Promise.resolve();
    await Promise.resolve();

    const result = await instance.handleCommand?.('minecraft.command', {});
    expect(result).toEqual({ ok: false, error: 'no command given' });
  });

  it('returns an error from handleCommand when not connected', async () => {
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    // Never call enable() — should never connect.
    const result = await instance.handleCommand?.('minecraft.command', { command: 'say hi' });
    expect(result).toEqual({ ok: false, error: 'Minecraft RCON not connected' });
  });

  it('surfaces a thrown error from rcon.send() as a failed ActionStepResult', async () => {
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    await Promise.resolve();
    await Promise.resolve();

    latestRcon().sendImpl = async () => {
      throw new Error('connection reset');
    };

    const result = await instance.handleCommand?.('minecraft.command', { command: 'say hi' });
    expect(result).toEqual({ ok: false, error: 'connection reset' });
  });

  it('handles a failed initial connect attempt and schedules a reconnect', async () => {
    vi.useFakeTimers();
    FakeRcon.connectImpl = async () => {
      throw new Error('ECONNREFUSED');
    };

    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    // Let the rejected connect() promise settle.
    await vi.advanceTimersByTimeAsync(0);
    expect(instance.isConnected()).toBe(false);

    // Now let a reconnect succeed.
    FakeRcon.connectImpl = async (opts) => {
      const inst = new FakeRcon(opts);
      FakeRcon.instances.push(inst);
      return inst;
    };
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeRcon.instances).toHaveLength(1);
    expect(instance.isConnected()).toBe(true);
  });

  it('reconnects after an "end" event while running', async () => {
    vi.useFakeTimers();
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeRcon.instances).toHaveLength(1);

    FakeRcon.instances[0].emit('end');
    expect(instance.isConnected()).toBe(false);

    await vi.advanceTimersByTimeAsync(5000);
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeRcon.instances).toHaveLength(2);
    expect(instance.isConnected()).toBe(true);
  });

  it('disable() ends the connection, marks disconnected, and suppresses reconnect', async () => {
    vi.useFakeTimers();
    const instance = minecraftModule.create(deps({ host: '10.0.0.5', password: 'secret' }));
    await instance.enable({});
    await vi.advanceTimersByTimeAsync(0);
    expect(instance.isConnected()).toBe(true);

    await instance.disable();
    expect(latestRcon().ended).toBe(true);
    expect(instance.isConnected()).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    // disable() closes the connection (which fires 'end'), which would
    // normally schedule a reconnect — running=false must suppress that.
    expect(FakeRcon.instances).toHaveLength(1);
  });
});
