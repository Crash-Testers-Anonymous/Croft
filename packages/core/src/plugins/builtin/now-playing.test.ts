import { type Database, nowPlayingState } from '@streamtool/db';
import type { ActionStepContext } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actionStepRegistry } from '../registry.js';
import { registerNowPlayingSteps } from './now-playing.js';

let state: unknown[] = [];
let config: unknown[] = [];
const db = {
  select: () => ({
    from: (table: unknown) => ({
      where: async () => (table === nowPlayingState ? state : config),
    }),
  }),
} as unknown as Database;
const publish = vi.fn().mockResolvedValue(1);
registerNowPlayingSteps({ db, publisher: { publish } as unknown as Redis, wsBroadcast: vi.fn() });

const run = () =>
  actionStepRegistry
    .get('song.current')!
    .execute({ event: { platform: 'youtube', data: {} } } as unknown as ActionStepContext, {});
const said = () => JSON.parse(publish.mock.calls[0]?.[1]).payload.message;

beforeEach(() => {
  publish.mockClear();
  state = [];
  config = [];
});

describe('song.current', () => {
  it('is silent until set up', async () => {
    await run();
    expect(publish).not.toHaveBeenCalled();
  });

  it('names the song, and says when an old one has expired', async () => {
    config = [{}];
    state = [{ track: { title: 'T', artist: 'A' }, expiresAt: new Date(Date.now() + 1000) }];
    await run();
    expect(said()).toBe('Now playing: T by A');
    publish.mockClear();
    state = [{ track: { title: 'T' }, expiresAt: new Date(Date.now() - 1) }];
    await run();
    expect(said()).toBe('Nothing is playing right now.');
  });
});
