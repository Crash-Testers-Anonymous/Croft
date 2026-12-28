import { describe, expect, it } from 'vitest';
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

  it('rests after a run, and carries on after a failed one', async () => {
    let runs = 0;
    const batcher = new Batcher<number>(
      async () => {
        runs++;
        await new Promise((done) => setTimeout(done, 20));
        if (runs === 1) throw new Error('away');
      },
      (old) => old,
    );
    await expect(batcher.add('a', 1).done).rejects.toThrow('away');
    batcher.keep('a', 1);
    const from = performance.now();
    await batcher.add('b', 2).done;
    expect(performance.now() - from).toBeGreaterThan(70); // four times 20 ms, and the run itself
    expect(runs).toBe(2);
  });
});
