import { describe, expect, it, vi } from 'vitest';
import { directParts, PartRun, type PartState } from './event-parts.js';

const now = () => new Date().toISOString();
const run = (saved: PartState | null = null, eventTime = now()) =>
  new PartRun(saved, saved !== null, eventTime, () => {});
const boom = async () => {
  throw new Error('boom');
};

describe('PartRun', () => {
  it('retries only the part that failed', async () => {
    const first = run();
    const good = vi.fn(async () => {});
    await first.handle(async (parts) => {
      await parts.safe('bad', boom);
      void parts.safe('good', good);
    });
    expect(first.retry).toEqual(['bad: boom']);

    const second = run(first.state);
    const again = vi.fn(async () => {});
    await second.handle(async (parts) => {
      await parts.safe('bad', again);
      await parts.safe('good', good);
    });
    expect(second.retry).toEqual([]);
    expect(again).toHaveBeenCalledTimes(1);
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('retries a once part that failed before it began, and gives it up after', async () => {
    const before = run();
    await before.handle(async (parts) => {
      expect(await parts.once('pay', boom)).toBe('retry');
    });
    expect(before.state.dead).toEqual({});

    const after = run();
    await after.handle(async (parts) => {
      const result = await parts.once('pay', async (begin) => {
        begin();
        await boom();
      });
      expect(result).toBe('given-up');
    });
    expect(after.retry).toEqual([]);
    expect(after.state.dead).toEqual({ pay: 'boom' });
  });

  it('after a crash runs safe parts and gives up once parts, except those that had ended', async () => {
    const crashed = run({ done: ['paid'], dead: {}, interrupted: true });
    const never = vi.fn(async () => {});
    const safe = vi.fn(async () => {});
    await crashed.handle(async (parts) => {
      expect(await parts.once('paid', never)).toBe('done');
      expect(await parts.once('post', never)).toBe('given-up');
      await parts.safe('count', safe);
    });
    expect(never).not.toHaveBeenCalled();
    expect(safe).toHaveBeenCalledTimes(1);
    expect(Object.keys(crashed.state.dead)).toEqual(['post']);
  });

  it('stays cut off when a later delivery fails before it gets to the part', async () => {
    const never = vi.fn(async () => {});
    const second = run({ done: [], dead: {}, interrupted: true });
    await second.handle(boom); // e.g. the actions could not be loaded
    expect(second.retry).toEqual(['boom']);

    const third = run(second.state);
    await third.handle(async (parts) => {
      expect(await parts.once('post', never)).toBe('given-up');
    });
    expect(never).not.toHaveBeenCalled();
  });

  it('gives up a late part that is too old or outdated, and says why', async () => {
    const never = vi.fn(async () => {});
    const why: [string, boolean][] = [];
    const onNotStarted = async (...args: [string, boolean]) => void why.push(args);
    const old = new Date(Date.now() - 90_000).toISOString();

    const late = run({ done: [], dead: {}, interrupted: false }, old);
    await late.handle(async (parts) => {
      await parts.once('a', never, { maxAgeMs: 60_000, onNotStarted });
      await parts.once('b', never, { outdated: 'the stream has ended', onNotStarted });
    });
    expect(never).not.toHaveBeenCalled();
    expect(why).toEqual([
      ['not started: 90 s after the event is too late', false],
      ['not started: the stream has ended', false],
    ]);

    // Its first delivery runs, however long it waited for core.
    const first = run(null, old);
    await first.handle(async (parts) => {
      expect(await parts.once('a', never, { maxAgeMs: 60_000 })).toBe('done');
    });
  });

  it('waits for parts the handler did not wait for, also when the handler throws', async () => {
    const r = run();
    let ended = false;
    await r.handle(async (parts) => {
      void parts.safe('slow', async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        ended = true;
      });
      throw new Error('handler');
    });
    expect(ended).toBe(true);
    expect(r.retry).toEqual(['handler']);
    expect(r.state.done).toEqual(['slow']);
  });
});

describe('directParts', () => {
  it('throws to the caller, or tells onError', async () => {
    await expect(directParts().safe('x', boom)).rejects.toThrow('boom');
    const onError = vi.fn();
    await directParts(onError).once('x', boom);
    expect(onError).toHaveBeenCalledWith('x', expect.any(Error));
  });
});
