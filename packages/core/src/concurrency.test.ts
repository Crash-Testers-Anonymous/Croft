import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter } from './concurrency.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('ConcurrencyLimiter', () => {
  it('runs work up to the limit immediately, in parallel', async () => {
    const limiter = new ConcurrencyLimiter(2);
    let concurrentlyRunning = 0;
    let maxObserved = 0;
    const gate = deferred<void>();

    const track = async () => {
      concurrentlyRunning++;
      maxObserved = Math.max(maxObserved, concurrentlyRunning);
      await gate.promise;
      concurrentlyRunning--;
    };

    const runs = [limiter.run(track), limiter.run(track), limiter.run(track)];
    // Give the two allowed slots a tick to actually start.
    await Promise.resolve();
    await Promise.resolve();

    expect(maxObserved).toBe(2);
    expect(limiter.pending).toBe(1); // the third is queued, not yet running

    gate.resolve();
    await Promise.all(runs);
    expect(limiter.pending).toBe(0);
  });

  it('propagates the return value and errors of the wrapped function', async () => {
    const limiter = new ConcurrencyLimiter(1);
    await expect(limiter.run(async () => 42)).resolves.toBe(42);
    await expect(
      limiter.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });

  it('drains queued work as running slots free up', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const order: number[] = [];
    const make = (n: number) => async () => {
      order.push(n);
    };
    await Promise.all([limiter.run(make(1)), limiter.run(make(2)), limiter.run(make(3))]);
    expect(order).toEqual([1, 2, 3]);
  });

  it('a failed task still frees its slot for the next queued task', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const first = limiter.run(async () => {
      throw new Error('boom');
    });
    let secondRan = false;
    const second = limiter.run(async () => {
      secondRan = true;
    });
    await expect(first).rejects.toThrow('boom');
    await second;
    expect(secondRan).toBe(true);
  });
});
