import { describe, expect, it, vi } from 'vitest';
import { directParts, PartRun, type PartState } from './event-parts.js';

const run = (saved: PartState | null = null, interrupted = false) =>
  new PartRun(saved, saved !== null || interrupted, interrupted, () => {});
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
    const crashed = run({ done: ['paid'], dead: {} }, true);
    const never = vi.fn(async () => {});
    const safe = vi.fn(async () => {});
    await crashed.handle(async (parts) => {
      expect(await parts.once('paid', never)).toBe('done');
      expect(await parts.once('post', never)).toBe('interrupted');
      await parts.safe('count', safe);
    });
    expect(never).not.toHaveBeenCalled();
    expect(safe).toHaveBeenCalledTimes(1);
    expect(Object.keys(crashed.state.dead)).toEqual(['post']);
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
