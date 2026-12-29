/** Instances added, changed or removed in the database are picked up while it runs. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { guardedFetch } = vi.hoisted(() => ({ guardedFetch: vi.fn() }));
vi.mock('@streamtool/shared', async (original) => ({
  ...(await original<typeof import('@streamtool/shared')>()),
  guardedFetch,
}));

import { httpPollModule } from './http-poll.js';

const row = (name: string, url: string) => ({
  id: name.length,
  name,
  url,
  method: 'GET',
  headers: {},
  pollIntervalMs: 5_000,
  jsonPath: '$.n',
  diffStrategy: 'any-change',
  enabled: true,
});

beforeEach(() => {
  vi.useFakeTimers();
  guardedFetch.mockReset();
  guardedFetch.mockImplementation(async () => new Response('{"n":1}'));
});
afterEach(() => vi.useRealTimers());

const polled = () => guardedFetch.mock.calls.map(([url]) => String(url));

it('starts, restarts and stops only what changed', async () => {
  let rows = [row('a', 'https://a.example/1')];
  const db = {
    select: () => ({ from: () => ({ where: async () => rows }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  };
  const instance = httpPollModule.create({ db, publish: vi.fn() } as never);
  await instance.enable({});

  // Refreshed every 3 seconds: an unchanged instance still gets to its 5 seconds.
  await vi.advanceTimersByTimeAsync(3_000);
  await instance.refresh?.();
  await vi.advanceTimersByTimeAsync(2_500);
  expect(polled()).toEqual(['https://a.example/1']);

  rows = [row('a', 'https://a.example/2'), row('bb', 'https://b.example/')];
  await instance.refresh?.();
  guardedFetch.mockClear();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(polled().sort()).toEqual(['https://a.example/2', 'https://b.example/']);

  rows = [row('bb', 'https://b.example/')];
  await instance.refresh?.();
  guardedFetch.mockClear();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(polled()).toEqual(['https://b.example/']);
  await instance.disable();
});
