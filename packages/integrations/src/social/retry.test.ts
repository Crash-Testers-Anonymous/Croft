import { EVENTS_DEDUP_KEY_PREFIX, type StreamEvent } from '@streamtool/shared';
import { describe, expect, it, vi } from 'vitest';
import { linkFacets, NETWORK_CLIENTS } from './networks.js';
import { neutraliseMentions } from './post-text.js';
import { retryable } from './runtime.js';

describe('retryable', () => {
  const event = { id: 'e1' } as StreamEvent;

  it('takes back the seen mark when the handler fails, so the redelivery is handled', async () => {
    const redis = { del: vi.fn(async () => 1) };
    const fail = retryable(redis, 'g', event, async () => {
      throw new Error('database down');
    });
    await expect(fail).rejects.toThrow('database down');
    expect(redis.del).toHaveBeenCalledWith(`${EVENTS_DEDUP_KEY_PREFIX}g:e1`);
  });

  it('keeps the mark on success', async () => {
    const redis = { del: vi.fn() };
    await retryable(redis, 'g', event, async () => {});
    expect(redis.del).not.toHaveBeenCalled();
  });
});

describe('post text', () => {
  it('neutralises mentions but not addresses or emails', () => {
    expect(neutraliseMentions('@a (@b@c.d) x@y.z https://m.social/@me')).toBe(
      '@\u200ba (@\u200bb@c.d) x@y.z https://m.social/@me',
    );
  });

  it('counts heavy emoji by bytes for Bluesky and keeps punctuation out of links', () => {
    expect(NETWORK_CLIENTS.bluesky.length('👨‍👩‍👧‍👦'.repeat(200))).toBeGreaterThan(300);
    expect(linkFacets('see https://a.example/x.')[0]?.features[0]?.uri).toBe('https://a.example/x');
  });
});
