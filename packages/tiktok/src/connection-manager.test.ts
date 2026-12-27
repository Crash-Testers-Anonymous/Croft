import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TikTokAdapter } from './adapter.js';
import { ConnectionManager } from './connection-manager.js';

vi.mock('@streamtool/shared', async (original) => ({
  ...(await original<typeof import('@streamtool/shared')>()),
  publishEvent: vi.fn(async () => {}),
}));

describe('ConnectionManager heartbeat (STREAM-34)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes the stream session on every check that finds the room live', async () => {
    vi.useFakeTimers();
    const handlers: Record<string, () => void> = {};
    const adapter = {
      on: (event: string, handler: () => void) => {
        handlers[event] = handler;
      },
      checkIsLive: vi.fn(async () => true),
      disconnect: vi.fn(async () => {}),
    } as unknown as TikTokAdapter;
    const heartbeat = vi.fn(async () => {});
    new ConnectionManager(adapter, {} as Redis, 'me', undefined, {
      livenessCheckMs: 1000,
      heartbeat,
    });
    handlers.connected?.();
    await vi.advanceTimersByTimeAsync(3000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
  });
});
