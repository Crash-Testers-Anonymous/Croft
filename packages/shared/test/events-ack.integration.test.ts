/** consumeEventsGroup when the connection is gone at the moment of the ack, on a real Valkey. */
import { once } from 'node:events';
import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { consumeEventsGroup, EVENTS_DEDUP_KEY_PREFIX } from '../src/redis-bus.js';

let valkey: StartedTestContainer;
let redis: Redis;
let admin: Redis;

beforeAll(async () => {
  valkey = await new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start();
  const url = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
  redis = new Redis(url);
  admin = new Redis(url);
}, 180_000);

afterAll(async () => {
  redis?.disconnect();
  admin?.disconnect();
  await valkey?.stop();
});

it('acks a handled event once the connection is back, without handling it again', async () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const onEvent = vi.fn(async () => {
    // Cut the connection for good: the XACK that follows fails.
    const ended = once(redis, 'end');
    redis.disconnect();
    await ended;
  });
  const group = consumeEventsGroup({
    redis,
    stream: 'ack-test',
    groupName: 'g',
    consumerName: 'c',
    onEvent,
    logger,
    blockMs: 100,
  });
  const pending = async () => ((await admin.xpending('ack-test', 'g')) as [number])[0];
  await vi.waitFor(async () => expect(await admin.exists('ack-test')).toBe(1));
  await admin.xadd('ack-test', '*', 'data', JSON.stringify({ id: 'e1', type: 'follow' }));

  await vi.waitFor(() =>
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('XACK'), expect.anything()),
  );
  expect(await pending()).toBe(1);

  await redis.connect();
  await vi.waitFor(async () => expect(await pending()).toBe(0), { timeout: 5_000 });
  group.stop();
  await group.done;
  expect(onEvent).toHaveBeenCalledTimes(1);
});

const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const pendingIn = async (stream: string) => ((await admin.xpending(stream, 'g')) as [number])[0];

/** A reader that reclaims quickly, on its own connection. */
function reader(stream: string, onEvent: () => Promise<void>, extra: object = {}) {
  const client = admin.duplicate();
  const group = consumeEventsGroup({
    redis: client,
    stream,
    groupName: 'g',
    consumerName: 'c',
    onEvent,
    logger: quiet,
    blockMs: 50,
    claimIdleMs: 100,
    claimIntervalMs: 100,
    ...extra,
  });
  return async () => {
    group.stop();
    await group.done;
    client.disconnect();
  };
}

/** Appends one event once the group exists. */
async function addEvent(stream: string) {
  await vi.waitFor(async () => expect(await admin.exists(stream)).toBe(1));
  await admin.xadd(stream, '*', 'data', JSON.stringify({ id: `${stream}-e`, type: 'follow' }));
}

it('after a restart, takes over an entry that was handled but never acked, and skips it', async () => {
  const onEvent = vi.fn(async () => {});
  // What a process leaves that handled an event and stopped before the ack got through.
  await admin.xgroup('CREATE', 'restart-test', 'g', '$', 'MKSTREAM');
  await addEvent('restart-test');
  await admin.xreadgroup('GROUP', 'g', 'old', 'STREAMS', 'restart-test', '>');
  await admin.set(`${EVENTS_DEDUP_KEY_PREFIX}g:restart-test-e`, '1', 'EX', 60);

  const stop = reader('restart-test', onEvent);
  await vi.waitFor(async () => expect(await pendingIn('restart-test')).toBe(0), { timeout: 5_000 });
  await stop();
  expect(onEvent).not.toHaveBeenCalled();
});

it('keeps an entry pending while the dead-letter write fails, and moves it once it works', async () => {
  await admin.set('broken-dlq', 'not a stream'); // XADD fails with WRONGTYPE
  const onEvent = vi.fn(async () => {
    throw new Error('always fails');
  });
  const stop = reader('dlq-test', onEvent, { maxDeliveries: 1, dlqStream: 'broken-dlq' });
  await addEvent('dlq-test');
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 400)); // a few reclaim passes
  expect(await pendingIn('dlq-test')).toBe(1);

  await admin.del('broken-dlq');
  await vi.waitFor(async () => expect(await pendingIn('dlq-test')).toBe(0), { timeout: 5_000 });
  await stop();
  expect(await admin.xlen('broken-dlq')).toBe(1);
  expect(onEvent).toHaveBeenCalledTimes(1);
});
