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
    expect(await isDuplicateDelivery(redis, 'msg-1')).toBe(false);
  });

  it('reports a replayed delivery id as duplicate', async () => {
    const redis = fakeRedis();
    await isDuplicateDelivery(redis, 'msg-1');
    expect(await isDuplicateDelivery(redis, 'msg-1')).toBe(true);
  });

  it('defaults to a 24h TTL', () => {
    expect(DEFAULT_DEDUPE_TTL_SECONDS).toBe(24 * 60 * 60);
  });
});

describe('payloadDedupeKey', () => {
  it('is deterministic for identical raw bodies', () => {
    const a = payloadDedupeKey(Buffer.from('{"hello":"world"}'));
    const b = payloadDedupeKey(Buffer.from('{"hello":"world"}'));
    expect(a).toBe(b);
  });

  it('changes when the body changes', () => {
    const a = payloadDedupeKey(Buffer.from('{"hello":"world"}'));
    const b = payloadDedupeKey(Buffer.from('{"hello":"there"}'));
    expect(a).not.toBe(b);
  });
});
