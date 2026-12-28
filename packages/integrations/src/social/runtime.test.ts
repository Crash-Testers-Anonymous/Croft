import type { Database } from '@streamtool/db';
import type { ConsumeEventsGroupOptions, EventParts, StreamEvent } from '@streamtool/shared';
import { expect, it, vi } from 'vitest';

let reader: ConsumeEventsGroupOptions;
const warn = vi.fn();
vi.mock('@streamtool/shared', async (original) => ({
  ...(await original<object>()),
  createRedisClient: () => ({ disconnect: () => {} }),
  consumeEventsGroup: (options: ConsumeEventsGroupOptions) => {
    reader = options;
    return { done: Promise.resolve(), stop: () => {} };
  },
  createLogger: () => ({ child: () => ({ warn, info: vi.fn(), error: vi.fn() }) }),
}));
const add = vi.fn(async () => {});
vi.mock('./mirror.js', async (original) => ({
  ...(await original<object>()),
  createMirror: () => ({ add, flush: async () => {} }),
}));
const { startSocial } = await import('./runtime.js');

it('does not mirror late chat lines, and says how many', async () => {
  vi.useFakeTimers();
  const discord = { name: 'discord', enabled: true, configRef: { mirrorChannelId: '42' } };
  const stop = startSocial({} as Database, [discord as never]);
  const done = async () => 'done' as const;
  const parts = (late: boolean): EventParts => ({
    late,
    redelivered: late,
    safe: done,
    once: done,
  });
  const line = { id: 'e', type: 'chat.message', platform: 'twitch', data: {} } as StreamEvent;
  await reader.onEvent(line, parts(false));
  for (let i = 0; i < 4; i++) await reader.onEvent(line, parts(true));
  expect(add).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  expect(warn).toHaveBeenCalledWith('chat lines came late and were not mirrored', { lines: 4 });
  await stop();
  vi.useRealTimers();
});
