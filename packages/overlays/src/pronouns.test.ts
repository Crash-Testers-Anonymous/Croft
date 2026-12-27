import { describe, expect, it, vi } from 'vitest';
import { createPronounLookup } from './pronouns.js';

const LIST = [
  { name: 'theythem', display: 'They/Them' },
  { name: 'sheher', display: 'She/Her' },
];

function fake(users: Record<string, unknown> = {}) {
  return vi.fn(async (url: string | URL) => {
    const path = String(url);
    if (path.endsWith('/pronouns')) return Response.json(LIST);
    const login = path.split('/').at(-1) ?? '';
    return Response.json(users[login] ?? []);
  });
}

const lookupWith = (fetchImpl: ReturnType<typeof fake>, now = () => 0) =>
  createPronounLookup({ baseUrl: 'http://pronouns.test/api', fetch: fetchImpl, now });

describe('pronoun lookup', () => {
  it('returns the display text for a viewer, and caches it', async () => {
    const fetchImpl = fake({ viewer: [{ pronoun_id: 'theythem' }] });
    const lookup = lookupWith(fetchImpl);
    expect(await lookup('Viewer')).toBe('They/Them');
    expect(await lookup('viewer')).toBe('They/Them');
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toEqual([
      'http://pronouns.test/api/users/viewer',
      'http://pronouns.test/api/pronouns',
    ]);
  });

  it('caches that a viewer has none, for a shorter time', async () => {
    let time = 0;
    const fetchImpl = fake();
    const lookup = lookupWith(fetchImpl, () => time);
    expect(await lookup('nobody')).toBeNull();
    expect(await lookup('nobody')).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    time = 61 * 60_000;
    await lookup('nobody');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('asks once when several messages arrive together', async () => {
    const fetchImpl = fake({ viewer: [{ pronoun_id: 'sheher' }] });
    const lookup = lookupWith(fetchImpl);
    const all = await Promise.all([lookup('viewer'), lookup('viewer'), lookup('viewer')]);
    expect(all).toEqual(['She/Her', 'She/Her', 'She/Her']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never calls out for something that is not a Twitch login', async () => {
    const fetchImpl = fake();
    const lookup = lookupWith(fetchImpl);
    for (const bad of ['', '../admin', 'a b', 'x'.repeat(26)]) expect(await lookup(bad)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('answers null when the service fails, and waits before asking again', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('down');
    });
    const lookup = lookupWith(fetchImpl as never);
    expect(await lookup('viewer')).toBeNull();
    expect(await lookup('viewer')).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps a bounded cache', async () => {
    const fetchImpl = fake();
    const lookup = createPronounLookup({
      baseUrl: 'http://pronouns.test/api',
      fetch: fetchImpl,
      maxEntries: 2,
    });
    for (const name of ['a', 'b', 'c', 'a']) await lookup(name);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('asks for a few viewers at a time and lets the rest wait their turn', async () => {
    const waiting: (() => void)[] = [];
    const fetchImpl = vi.fn(async (url: string | URL) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return Response.json(String(url).endsWith('/pronouns') ? LIST : [{ pronoun_id: 'sheher' }]);
    });
    const lookup = lookupWith(fetchImpl);
    const all = Array.from({ length: 10 }, (_, i) => lookup(`viewer${i}`));
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    let done = false;
    const result = Promise.all(all).finally(() => {
      done = true;
    });
    while (!done) {
      expect(waiting.length).toBeLessThanOrEqual(4); // three viewers and the one name list
      waiting.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(await result).toEqual(Array(10).fill('She/Her'));
    expect(fetchImpl.mock.calls.filter((c) => String(c[0]).endsWith('/pronouns'))).toHaveLength(1);
  });
});
