import { afterEach, expect, it, vi } from 'vitest';
import { Cached } from './cached.js';

afterEach(() => {
  vi.useRealTimers();
});

it('reads once for everybody who asks, and again when the time is up', async () => {
  vi.useFakeTimers();
  const cached = new Cached<number>(5000);
  let reads = 0;
  const get = () => cached.get(async () => ++reads);
  expect(await Promise.all([get(), get(), get()])).toEqual([1, 1, 1]);
  vi.advanceTimersByTime(4999);
  expect(await get()).toBe(1);
  vi.advanceTimersByTime(1);
  expect(await get()).toBe(2);
});

it('does not trust a read that was under way when the value changed', async () => {
  vi.useFakeTimers();
  const cached = new Cached<string>();
  let finish = (_value: string) => {};
  const slow = cached.get(() => new Promise((resolve) => (finish = resolve)));
  cached.clear();
  expect(await cached.get(async () => 'new')).toBe('new');
  finish('old');
  expect(await slow).toBe('old');
  expect(await cached.get(async () => 'newer')).toBe('new');
});

it('tries again after a failed read', async () => {
  const cached = new Cached<string>();
  await expect(cached.get(() => Promise.reject(new Error('away')))).rejects.toThrow('away');
  expect(await cached.get(async () => 'back')).toBe('back');
});
