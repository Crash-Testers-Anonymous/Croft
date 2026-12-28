import { expect, it } from 'vitest';
import { StorageQueue } from './storage-queue.js';

it('works one at a time and drops the oldest when it is full', async () => {
  const queue = new StorageQueue(3);
  const done: number[] = [];
  let busy = 0;
  const work = (n: number) => async () => {
    expect(++busy).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1));
    busy--;
    done.push(n);
  };
  for (let n = 0; n < 10; n++) queue.add(work(n));
  expect(queue.size).toBe(3);
  await queue.idle();
  expect(done).toEqual([0, 7, 8, 9]); // the first had started already
});

it('goes on after work that fails, and can be waited for', async () => {
  const queue = new StorageQueue();
  const done: number[] = [];
  queue.add(async () => {
    throw new Error('database away');
  });
  queue.add(async () => void done.push(1));
  await queue.idle();
  queue.add(async () => void done.push(2));
  await queue.idle();
  expect(done).toEqual([1, 2]);
});
