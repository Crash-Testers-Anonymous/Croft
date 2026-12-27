import type { ApiClient } from '@twurple/api';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamReconciler } from './reconcile.js';
import * as redisModule from './redis.js';

vi.mock('./redis.js', () => ({ publishEvent: vi.fn() }));

function fakeApi(streamOrNull: unknown): ApiClient {
  return {
    streams: {
      getStreamByUserId: vi.fn().mockResolvedValue(streamOrNull),
    },
  } as unknown as ApiClient;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('StreamReconciler', () => {
  it('refreshes the live session on a check that finds the channel live, not otherwise', async () => {
    for (const [stream, calls] of [
      [{ id: 'stream-1' }, 1],
      [null, 0],
    ] as const) {
      const heartbeat = vi.fn(async () => {});
      const reconciler = new StreamReconciler(
        fakeApi(stream),
        {} as Redis,
        'broadcaster-1',
        'zoe',
        1_000_000,
        heartbeat,
      );
      vi.clearAllMocks();
      reconciler.start();
      await vi.waitFor(() => expect(redisModule.publishEvent).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 0));
      expect(heartbeat).toHaveBeenCalledTimes(calls);
      reconciler.stop();
    }
  });

  it('gives the reconciled online event the title and start time of the stream', async () => {
    // HelixStream getters (title, gameName, startDate).
    const api = fakeApi({
      id: 's',
      title: 'Night',
      gameName: 'Chess',
      startDate: new Date('2026-01-01T20:00:00Z'),
    } as never);
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 1_000_000);
    reconciler.start();
    await vi.waitFor(() =>
      expect(redisModule.publishEvent).toHaveBeenCalledWith(
        {},
        expect.objectContaining({
          data: { title: 'Night', categoryName: 'Chess', startedAt: '2026-01-01T20:00:00.000Z' },
        }),
      ),
    );
    reconciler.stop();
  });

  it('publishes stream.online on the first check when the channel is already live', async () => {
    const api = fakeApi({ id: 'stream-1' });
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 1_000_000);
    reconciler.start();
    await vi.waitFor(() => expect(redisModule.publishEvent).toHaveBeenCalledTimes(1));
    expect(redisModule.publishEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ type: 'stream.online', platform: 'twitch' }),
    );
    reconciler.stop();
  });

  it('publishes stream.offline on the first check when the channel is not live', async () => {
    const api = fakeApi(null);
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 1_000_000);
    reconciler.start();
    await vi.waitFor(() => expect(redisModule.publishEvent).toHaveBeenCalledTimes(1));
    expect(redisModule.publishEvent).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ type: 'stream.offline', platform: 'twitch' }),
    );
    reconciler.stop();
  });

  it('does not republish when state is unchanged across checks', async () => {
    const api = fakeApi({ id: 'stream-1' });
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 1_000_000);
    reconciler.start();
    await vi.waitFor(() => expect(redisModule.publishEvent).toHaveBeenCalledTimes(1));
    await (reconciler as unknown as { check(): Promise<void> }).check();
    expect(redisModule.publishEvent).toHaveBeenCalledTimes(1);
    reconciler.stop();
  });

  it('publishes a corrective stream.offline when the channel goes offline between checks', async () => {
    const api = fakeApi({ id: 'stream-1' });
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 1_000_000);
    reconciler.start();
    await vi.waitFor(() => expect(redisModule.publishEvent).toHaveBeenCalledTimes(1));

    (api.streams.getStreamByUserId as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await (reconciler as unknown as { check(): Promise<void> }).check();

    expect(redisModule.publishEvent).toHaveBeenCalledTimes(2);
    expect(redisModule.publishEvent).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ type: 'stream.offline' }),
    );
    reconciler.stop();
  });

  it('does not throw and retries on the next interval when the API call fails', async () => {
    const api = {
      streams: { getStreamByUserId: vi.fn().mockRejectedValue(new Error('rate limited')) },
    } as unknown as ApiClient;
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 1_000_000);
    expect(() => reconciler.start()).not.toThrow();
    await vi.waitFor(() => expect(api.streams.getStreamByUserId).toHaveBeenCalled());
    expect(redisModule.publishEvent).not.toHaveBeenCalled();
    reconciler.stop();
  });

  it('stops checking once stop() is called', async () => {
    const api = fakeApi(null);
    const reconciler = new StreamReconciler(api, {} as Redis, 'broadcaster-1', 'zoe', 5);
    reconciler.start();
    await vi.waitFor(() => expect(redisModule.publishEvent).toHaveBeenCalledTimes(1));
    reconciler.stop();
    const callsAtStop = (redisModule.publishEvent as ReturnType<typeof vi.fn>).mock.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(redisModule.publishEvent).toHaveBeenCalledTimes(callsAtStop);
  });
});
