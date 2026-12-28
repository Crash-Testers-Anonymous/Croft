/** Failed, slow, cut-off and poison events on a real Valkey (docs/redis-streams-migration.md section 4). */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { EventParts } from '../src/event-parts.js';
import { type ConsumeEventsGroupOptions, consumeEventsGroup } from '../src/redis-bus.js';
import type { StreamEvent } from '../src/types.js';

type OnEvent = (event: StreamEvent, parts: EventParts) => Promise<void>;

let valkey: StartedTestContainer;
let admin: Redis;
let stream: string;
let dlq: string;
let groupName: string;
let stops: (() => Promise<void>)[];
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

beforeAll(async () => {
  valkey = await new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start();
  admin = new Redis(`redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`);
}, 180_000);
afterAll(async () => {
  admin?.disconnect();
  await valkey?.stop();
});
beforeEach(() => {
  stream = `s-${randomUUID()}`;
  dlq = `${stream}-dlq`;
  groupName = `g-${stream}`; // the seen marker is per group and event id
  stops = [];
});
afterEach(async () => {
  await Promise.all(stops.map((stop) => stop()));
});

async function reader(
  name: string,
  onEvent: OnEvent,
  extra: Partial<ConsumeEventsGroupOptions> = {},
  client = admin.duplicate(),
) {
  const group = consumeEventsGroup({
    redis: client,
    stream,
    dlqStream: dlq,
    groupName,
    consumerName: name,
    onEvent,
    logger: quiet,
    blockMs: 20,
    claimIdleMs: 300,
    claimIntervalMs: 50,
    ...extra,
  });
  await vi.waitFor(async () => expect(await admin.exists(stream)).toBe(1));
  let ended = false;
  const stop = async () => {
    if (ended) return;
    ended = true;
    group.stop();
    await group.done;
    client.disconnect();
  };
  stops.push(stop);
  /** The process is gone: nothing it was doing goes on, nothing is acked or kept claimed. */
  const die = () => {
    ended = true;
    client.disconnect();
    group.stop();
    group.done.catch(() => {});
  };
  return { stop, die };
}

const send = (id: string) =>
  admin.xadd(stream, '*', 'data', JSON.stringify({ id, type: 'follow', data: {} }));
const pending = async () => ((await admin.xpending(stream, groupName)) as [number])[0];
const settled = (timeout = 8_000) =>
  vi.waitFor(async () => expect(await pending()).toBe(0), { timeout, interval: 50 });
const deadLetters = async () =>
  (await admin.xrange(dlq, '-', '+')).map(([, f]) =>
    Object.fromEntries(f.flatMap((v, i) => (i % 2 ? [] : [[v, f[i + 1]]]))),
  );

it('tries a failed event again, and only the part that failed', async () => {
  const good = vi.fn();
  const bad = vi.fn().mockRejectedValueOnce(new Error('database away')).mockResolvedValue(0);
  await reader('a', async (_e, parts) => {
    await parts.once('good', async (begin) => {
      begin();
      good();
    });
    await parts.safe('bad', bad);
  });
  await send('e1');
  await vi.waitFor(() => expect(bad).toHaveBeenCalledTimes(2), { timeout: 5_000 });
  await settled();
  expect(good).toHaveBeenCalledTimes(1);
  expect(await deadLetters()).toEqual([]);
});

it('leaves a slow handler alone, with a second consumer waiting to take over', async () => {
  let running = 0;
  const slow = vi.fn(async () => {
    running++;
    await new Promise((resolve) => setTimeout(resolve, 1_500)); // five times claimIdleMs
    running--;
  });
  await reader('a', slow);
  await send('e1');
  await vi.waitFor(() => expect(slow).toHaveBeenCalled());
  await reader('b', slow);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(running).toBe(1);
  expect(await pending()).toBe(1); // not acked while it still runs
  await settled();
  expect(slow).toHaveBeenCalledTimes(1);
  expect(running).toBe(0);
});

it('after a crash runs what is safe and dead-letters what is not', async () => {
  const post = vi.fn();
  const count = vi.fn();
  const handler =
    (crash: boolean): OnEvent =>
    async (_e, parts) => {
      await parts.once('post', async (begin) => {
        begin();
        post();
      });
      await parts.safe('count', async () => count());
      if (crash) await new Promise(() => {}); // died before the ack
    };
  const a = await reader('a', handler(true));
  await send('e1');
  await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1));
  a.die();

  await reader('b', handler(false));
  await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(2), { timeout: 5_000 });
  await settled();
  expect(post).toHaveBeenCalledTimes(1);
  const [dead, ...more] = await deadLetters();
  expect(more).toEqual([]);
  expect(dead).toMatchObject({ group: groupName, lastError: expect.stringContaining('post: ') });
  expect(JSON.parse(dead.data).id).toBe('e1');
});

/** While this process stands still it does not keep its entries either. Returns what wakes it up. */
function standStill(client: Redis): () => void {
  let still = true;
  const real = client.eval.bind(client) as (...args: unknown[]) => Promise<unknown>;
  Object.assign(client, {
    eval: async (...args: unknown[]) =>
      still && String(args[0]).includes('JUSTID') ? null : real(...args),
  });
  return () => {
    still = false;
  };
}

/** A connection on which the next calls of one command fail. `written`: Valkey did carry them out,
 * only the answer was lost. */
function failing(command: 'get' | 'set' | 'eval', times: number, written = false) {
  const client = admin.duplicate();
  const real = client[command].bind(client) as (...args: unknown[]) => Promise<unknown>;
  const failed = vi.fn();
  Object.assign(client, {
    [command]: async (...args: unknown[]) => {
      if (failed.mock.calls.length >= times) return real(...args);
      if (written) await real(...args);
      failed();
      throw new Error('no answer');
    },
  });
  return { client, failed };
}

/** Posts, and stays unfinished in the first process. */
function posting() {
  const post = vi.fn();
  const handler =
    (hang: boolean): OnEvent =>
    async (_e, parts) => {
      await parts.once('post', async (begin) => {
        begin();
        post();
      });
      if (hang) await new Promise(() => {});
    };
  return { post, handler };
}

it.each([
  ['the marker cannot be read', 'get', false],
  ['the marker cannot be written', 'eval', false],
  ['the marker is written, but the answer is lost', 'eval', true],
] as const)('after a crash, twice in a row: %s', async (_what, command, written) => {
  const { post, handler } = posting();
  const a = await reader('a', handler(true));
  await send('e1');
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  a.die();

  const { client, failed } = failing(command, 2, written);
  await reader('b', handler(false), {}, client);
  await settled();
  expect(failed).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await deadLetters()).toHaveLength(1);
});

it.each([
  ['did not arrive', false],
  ['was written, but the answer is lost', true],
])('an event whose first marker %s runs once', async (_what, written) => {
  const { post, handler } = posting();
  const { client, failed } = failing('set', 1, written);
  await reader('a', handler(false), {}, client);
  await send('e1');
  await vi.waitFor(() => expect(post).toHaveBeenCalled(), { timeout: 5_000 });
  await settled();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await deadLetters()).toEqual([]);
});

it('an event published twice runs once, also when its marker cannot be read', async () => {
  const { post, handler } = posting();
  const { client, failed } = failing('get', 2);
  await reader('a', handler(false), {}, client);
  await send('e1');
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  await send('e1');
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(2), { timeout: 5_000 });
  await settled();
  expect(post).toHaveBeenCalledTimes(1);
  expect(await deadLetters()).toEqual([]);
});

it('a process that stood still before writing its marker does not start a second run', async () => {
  const { post, handler } = posting();
  const client = admin.duplicate();
  const real = client.set.bind(client) as (...args: unknown[]) => Promise<unknown>;
  let wake = () => {};
  const asleep = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const slept = vi.fn();
  Object.assign(client, {
    set: async (...args: unknown[]) => {
      if (slept.mock.calls.length === 0) {
        slept();
        await asleep;
      }
      return real(...args);
    },
  });
  standStill(client);
  await reader('a', handler(false), {}, client);
  await send('e1');
  await vi.waitFor(() => expect(slept).toHaveBeenCalled());
  let finish = () => {};
  const busy = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await reader('b', async (event, parts) => {
    await handler(false)(event, parts);
    await busy;
  });
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1), { timeout: 5_000 });
  wake();
  await new Promise((resolve) => setTimeout(resolve, 300));
  finish();
  await settled();
  expect(post).toHaveBeenCalledTimes(1);
});

it('nor does one that stood still between reading a marker and writing its own', async () => {
  const { post, handler } = posting();
  // A failed run left the part unstarted, so whoever is next may run it.
  const a = await reader('a', async () => {
    throw new Error('database away');
  });
  await send('e1');
  const key = `streamtool:events:seen:${groupName}:e1`;
  await vi.waitFor(async () => expect(await admin.get(key)).toContain('"running":false'));
  await a.stop();

  const client = admin.duplicate();
  const real = client.get.bind(client) as (...args: unknown[]) => Promise<unknown>;
  let wake = () => {};
  const asleep = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const read = vi.fn();
  Object.assign(client, {
    get: async (...args: unknown[]) => {
      const answer = await real(...args);
      read();
      await asleep;
      return answer;
    },
  });
  await reader('b', handler(false), { claimIntervalMs: 50 }, client);
  await vi.waitFor(() => expect(read).toHaveBeenCalled(), { timeout: 5_000 });
  standStill(client);
  let finish = () => {};
  const busy = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await reader('c', async (event, parts) => {
    await handler(false)(event, parts);
    await busy;
  });
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1), { timeout: 5_000 });
  wake();
  await new Promise((resolve) => setTimeout(resolve, 300));
  finish();
  await settled();
  expect(post).toHaveBeenCalledTimes(1);
});

it('a process that stood still does not take its entry back from the one that has it now', async () => {
  const hang: OnEvent = () => new Promise(() => {});
  const owner = async () =>
    ((await admin.xpending(stream, groupName, '-', '+', 1)) as [string, string][])[0]?.[1];
  const client = admin.duplicate();
  const wake = standStill(client);
  const a = await reader('a', hang, {}, client);
  await send('e1');
  await vi.waitFor(async () => expect(await owner()).toBe('a'));
  const b = await reader('b', hang);
  await vi.waitFor(async () => expect(await owner()).toBe('b'), { timeout: 5_000 });
  wake();
  await new Promise((resolve) => setTimeout(resolve, 500)); // several rounds of keeping entries
  expect(await owner()).toBe('b');
  a.die();
  b.die();
});

it('keeps what it knows of a failed run when that could not be saved', async () => {
  const { post } = posting();
  const again = vi.fn().mockRejectedValueOnce(new Error('database away')).mockResolvedValue(0);
  const { client, failed } = failing('eval', 1); // saves how the run ended
  await reader(
    'a',
    async (_e, parts) => {
      await parts.once('post', async (begin) => {
        begin();
        post();
      });
      await parts.once('again', again);
    },
    {},
    client,
  );
  await send('e1');
  await vi.waitFor(() => expect(again).toHaveBeenCalledTimes(2), { timeout: 5_000 });
  await settled();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await deadLetters()).toEqual([]);
});

it('two consumers handle every event once, also the ones that fail first', async () => {
  const runs = new Map<string, number>();
  const failedOnce = new Set<string>();
  const handler: OnEvent = async (event, parts) => {
    await parts.once('post', async (begin) => {
      if (event.id.endsWith('5') && !failedOnce.has(event.id)) {
        failedOnce.add(event.id);
        throw new Error('not yet');
      }
      begin();
      runs.set(event.id, (runs.get(event.id) ?? 0) + 1);
    });
  };
  await reader('a', handler);
  await reader('b', handler);
  const ids = Array.from({ length: 60 }, (_, i) => `e${i}`);
  await Promise.all(ids.map(send));
  await vi.waitFor(() => expect(runs.size).toBe(60), { timeout: 8_000 });
  await settled();
  expect([...runs.values()].every((n) => n === 1)).toBe(true);
  expect(failedOnce.size).toBe(6);
  expect(await deadLetters()).toEqual([]);
});

it('works through many failed events without waiting for a pass each time', async () => {
  let away = true;
  const seen = new Set<string>();
  const handler = async (event: StreamEvent) => {
    if (away) throw new Error('database away');
    seen.add(event.id);
  };
  await reader('a', handler, { claimBatchSize: 5, claimIntervalMs: 2_000 });
  for (let i = 0; i < 50; i++) await send(`e${i}`);
  await vi.waitFor(async () => expect(await pending()).toBe(50));
  away = false;
  await settled(6_000); // ten passes, two seconds apart, would take twenty
  expect(seen.size).toBe(50);
});

it('puts a poison event in the dead-letter stream after maxDeliveries, others go on', async () => {
  const good = vi.fn();
  const poison = vi.fn(async () => {
    throw new Error('always');
  });
  await reader(
    'a',
    async (event, parts) => {
      await parts.once('good', async (begin) => {
        begin();
        good(event.id);
      });
      if (event.id === 'bad') await parts.safe('poison', poison);
    },
    { maxDeliveries: 3 },
  );
  await send('bad');
  await send('fine');
  await vi.waitFor(async () => expect(await deadLetters()).toHaveLength(1), { timeout: 8_000 });
  await settled();
  expect(poison).toHaveBeenCalledTimes(3);
  expect(good.mock.calls.flat().sort()).toEqual(['bad', 'fine']);
  expect((await deadLetters())[0]).toMatchObject({
    deliveryCount: '3',
    lastError: 'poison: always',
  });
});
