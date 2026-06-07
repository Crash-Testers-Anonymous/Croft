import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEDUPE_TTL_SECONDS,
  isDuplicateDelivery,
  payloadDedupeKey,
} from './webhook-dedupe.js';

/** Minimal in-memory stand-in for the one ioredis call this module makes — `SET key val NX EX ttl`. */
function fakeRedis(): Redis {
  const store = new Set<string>();
  return {
    async set(key: string, _val: string, _ex: 'EX', _ttl: number, nx: 'NX') {
      if (nx !== 'NX') throw new Error('expected NX');
      if (store.has(key)) return null;
      store.add(key);
      return 'OK';
    },
  } as unknown as Redis;
}

describe('isDuplicateDelivery', () => {
  it('claims a fresh delivery id and reports it as new', async () => {
    const redis = fakeRedis();
    const duplicate = await isDuplicateDelivery(redis, 'kofi', 'msg-1');
    expect(duplicate).toBe(false);
  });

  it('reports a replayed delivery id as duplicate', async () => {
    const redis = fakeRedis();
    await isDuplicateDelivery(redis, 'kofi', 'msg-1');
    const duplicate = await isDuplicateDelivery(redis, 'kofi', 'msg-1');
    expect(duplicate).toBe(true);
  });

  it('namespaces delivery ids per integration, so the same id from two providers does not collide', async () => {
    const redis = fakeRedis();
    await isDuplicateDelivery(redis, 'kofi', 'shared-id');
    const duplicate = await isDuplicateDelivery(redis, 'patreon', 'shared-id');
    expect(duplicate).toBe(false);
  });

  it('defaults to a 24h TTL', () => {
    expect(DEFAULT_DEDUPE_TTL_SECONDS).toBe(24 * 60 * 60);
  });
});

describe('payloadDedupeKey', () => {
  it('is deterministic for the same stable fields', () => {
    const a = payloadDedupeKey(['alice', 'mug', 5, 'USD', 'thanks!']);
    const b = payloadDedupeKey(['alice', 'mug', 5, 'USD', 'thanks!']);
    expect(a).toBe(b);
  });

  it('changes when any field changes', () => {
    const a = payloadDedupeKey(['alice', 'mug', 5, 'USD', 'thanks!']);
    const b = payloadDedupeKey(['alice', 'mug', 6, 'USD', 'thanks!']);
    expect(a).not.toBe(b);
  });

  it('treats undefined fields consistently rather than throwing', () => {
    expect(() =>
      payloadDedupeKey(['alice', undefined, undefined, undefined, undefined]),
    ).not.toThrow();
  });
});
