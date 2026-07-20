/**
 * voicemod.command's handleCommand behavior: correct message shape sent for
 * a "select voice" command, and error handling when not connected. Mocks
 * the `ws` WebSocket entirely — this never opens a real socket to a local
 * Voicemod instance, it only exercises handleCommand's own branching and
 * the request/response correlation via `id`.
 */
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

const FAKE_CLIENT_KEY = ['fake', 'voicemod', 'client', 'key'].join('-');

let lastSocket: FakeWebSocket | undefined;

class FakeWebSocket extends EventEmitter {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeWebSocket.OPEN;
  sent: string[] = [];

  constructor(_url: string) {
    super();
    lastSocket = this;
    // Simulate the connection opening on the next tick, like a real socket.
    queueMicrotask(() => this.emit('open'));
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close');
  }

  /** Test helper: simulate Voicemod replying to the most recent sent message. */
  reply(payload: Record<string, unknown>) {
    const lastMsg = JSON.parse(this.sent[this.sent.length - 1] ?? '{}');
    this.emit('message', Buffer.from(JSON.stringify({ id: lastMsg.id, payload })));
  }
}

vi.mock('ws', () => ({ WebSocket: FakeWebSocket }));

const { voicemodModule } = await import('./voicemod.js');

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn(),
    redis: {} as IntegrationDeps['redis'],
  };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('voicemod.command (handleCommand message shape + connection state)', () => {
  beforeEach(() => {
    lastSocket = undefined;
  });

  it('errors when not connected (no clientKey configured, enable() no-ops)', async () => {
    const instance = voicemodModule.create(deps({}));
    await instance.enable({});
    const result = await instance.handleCommand?.('voicemod.command', {
      command: 'selectVoice',
      voiceId: 'robot',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/not connected/);
  });

  it('errors for an unsupported command even when connected', async () => {
    const instance = voicemodModule.create(deps({ clientKey: FAKE_CLIENT_KEY }));
    await instance.enable({});
    await flushMicrotasks();
    lastSocket?.reply({ ok: true }); // ack registerClient
    await flushMicrotasks();

    const result = await instance.handleCommand?.('voicemod.command', {
      command: 'doTheThing',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/unsupported voicemod command/);
  });

  it('sends a loadVoice-shaped message for a selectVoice command and resolves ok once connected', async () => {
    const instance = voicemodModule.create(deps({ clientKey: FAKE_CLIENT_KEY }));
    await instance.enable({});
    await flushMicrotasks();
    // First sent message is the registerClient handshake.
    expect(JSON.parse(lastSocket?.sent[0] ?? '{}')).toMatchObject({
      action: 'registerClient',
      payload: { clientKey: FAKE_CLIENT_KEY },
    });
    lastSocket?.reply({ ok: true });
    await flushMicrotasks();
    expect(instance.isConnected()).toBe(true);

    const resultPromise = instance.handleCommand?.('voicemod.command', {
      command: 'selectVoice',
      voiceId: 'robot',
    });
    await flushMicrotasks();
    const sentMsg = JSON.parse(lastSocket?.sent[lastSocket.sent.length - 1] ?? '{}');
    expect(sentMsg).toMatchObject({ action: 'loadVoice', payload: { voiceId: 'robot' } });

    lastSocket?.reply({ voiceId: 'robot', loaded: true });
    const result = await resultPromise;
    expect(result?.ok).toBe(true);
    expect(result?.output).toMatchObject({ voiceId: 'robot', loaded: true });
  });

  it('returns ok:false with the underlying error when the request times out', async () => {
    vi.useFakeTimers();
    try {
      const instance = voicemodModule.create(deps({ clientKey: FAKE_CLIENT_KEY }));
      await instance.enable({});
      await vi.advanceTimersByTimeAsync(0);
      lastSocket?.reply({ ok: true });
      await vi.advanceTimersByTimeAsync(0);

      const resultPromise = instance.handleCommand?.('voicemod.command', {
        command: 'unloadVoice',
      });
      await vi.advanceTimersByTimeAsync(5001);
      const result = await resultPromise;
      expect(result?.ok).toBe(false);
      expect(result?.error).toMatch(/timed out/);
    } finally {
      vi.useRealTimers();
    }
  });
});
