import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Batcher } from './batcher.js';

describe('Batcher', () => {
  it('runs one batch at a time, with everything that came in meanwhile', async () => {
    const runs: number[][] = [];
    let release = () => {};
    const batcher = new Batcher<number>(
      async (batch) => {
        runs.push([...batch.values()]);
        await new Promise<void>((done) => (release = done));
      },
      (old, added) => old + added,
    );
    const one = batcher.add('a', 1);
    await Promise.resolve();
    const two = batcher.add('a', 2);
    const three = batcher.add('a', 3);
    batcher.add('b', 4);
    expect([one.first, two.first, three.first]).toEqual([true, true, false]);
    expect(runs).toEqual([[1]]);
    release();
    await one.done;
    await expect.poll(() => runs).toEqual([[1], [5, 4]]);
    release();
    await three.done;
  });

  describe('the rest after a run', () => {
    let clock = 0;
    beforeEach(() => {
      clock = 0;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });
    const pass = async (ms: number) => {
      clock += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };

    /** A batcher whose runs take `ms`; the first one fails. */
    function slow(ms: number) {
      const runs: string[][] = [];
      const batcher = new Batcher<number>(
        async (batch) => {
          runs.push([...batch.keys()]);
          await new Promise((done) => setTimeout(done, ms));
          if (runs.length === 1) throw new Error('away');
        },
        (old) => old,
      );
      return { runs, batcher };
    }

    it.each([
      [20, 80], // four times the run
      [300, 500], // but never longer than this
    ])('after %i ms of work is %i ms, also when the run failed', async (work, rest) => {
      const { runs, batcher } = slow(work);
      const failed = expect(batcher.add('a', 1).done).rejects.toThrow('away');
      await pass(0); // it starts
      await pass(work);
      await failed;
      batcher.keep('a', 1);
      const { done } = batcher.add('b', 2);
      await pass(rest - 1);
      expect(runs).toEqual([['a']]);
      await pass(1);
      expect(runs).toEqual([['a'], ['a', 'b']]);
      await pass(work);
      await done;
    });

    it('counts from the end of the run, not from the next item', async () => {
      const { runs, batcher } = slow(20);
      batcher.add('a', 1).done.catch(() => {});
      await pass(0);
      await pass(20);
      await pass(80);
      batcher.add('b', 2);
      await pass(0);
      expect(runs).toHaveLength(2);
    });

    it('is not cut short by a timer that fires early', async () => {
      const { runs, batcher } = slow(20);
      batcher.add('a', 1).done.catch(() => {});
      await pass(0);
      await pass(20);
      batcher.add('b', 2);
      await vi.advanceTimersByTimeAsync(0);
      clock += 78; // two milliseconds behind the timer
      await vi.advanceTimersByTimeAsync(80);
      expect(runs).toHaveLength(1);
      await pass(2);
      expect(runs).toHaveLength(2);
    });
  });
});
