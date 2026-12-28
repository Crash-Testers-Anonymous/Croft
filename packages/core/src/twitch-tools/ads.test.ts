import type { StreamEvent } from '@streamtool/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AdBreak, AdService, type AdStore } from './ads.js';
import { adSettingsSchema } from './settings.js';
import { fakeTwitch } from './test-fakes.js';

function memoryStore() {
  const rows: AdBreak[] = [];
  let warned: string | null = null;
  const store: AdStore = {
    latest: async () => rows.at(-1) ?? null,
    running: async () => rows.filter((r) => !r.endedAt),
    async insert(row) {
      rows.push({ ...row, id: rows.length + 1, endedAt: null });
    },
    async end(id, at) {
      const row = rows.find((r) => r.id === id);
      if (!row || row.endedAt) return false;
      row.endedAt = at;
      return true;
    },
    warnedFor: async () => warned,
    async setWarnedFor(at) {
      warned = at;
    },
  };
  return { store, rows };
}

const START = Date.parse('2026-01-01T12:00:00Z');

function begin(at: number, durationSeconds: number): StreamEvent {
  return {
    id: 'e',
    platform: 'twitch',
    type: 'ad.begin',
    timestamp: new Date(at).toISOString(),
    source: { userId: 'b', username: 'b', displayName: 'B' },
    data: { durationSeconds, startedAt: new Date(at).toISOString(), isAutomatic: true },
  };
}

describe('AdService', () => {
  let clock: number;
  let memory: ReturnType<typeof memoryStore>;
  let twitch: ReturnType<typeof fakeTwitch>;
  let said: string[];
  let published: string[];
  let enabled: boolean;
  const make = () =>
    new AdService({
      store: memory.store,
      settings: async () => adSettingsSchema.parse({ enabled }),
      twitch,
      say: async (m) => {
        said.push(m);
      },
      publish: async (e) => {
        published.push(e.type);
      },
      canWarn: async () => true,
      now: () => clock,
    });

  beforeEach(() => {
    clock = START;
    memory = memoryStore();
    twitch = fakeTwitch();
    said = [];
    published = [];
    enabled = true;
  });

  it('records a break once and ends it once', async () => {
    const service = make();
    await service.onBegin(begin(START, 90));
    await service.onBegin(begin(START, 90));
    expect(memory.rows).toHaveLength(1);
    expect(said).toHaveLength(1);
    clock += 89_000;
    await service.tick();
    expect(published).toEqual([]);
    clock += 2_000;
    await service.tick();
    await service.tick();
    expect(published).toEqual(['ad.end']);
    expect(said).toHaveLength(2);
  });

  it('says nothing in chat until switched on, but still fires ad.end for actions', async () => {
    enabled = false;
    const service = make();
    await service.onBegin(begin(START, 30));
    clock += 31_000;
    await service.tick();
    expect(said).toEqual([]);
    expect(published).toEqual(['ad.end']);
  });

  it('ends a break that finished long ago without telling chat', async () => {
    await make().onBegin(begin(START, 30));
    said.length = 0;
    clock += 11 * 60_000;
    await make().tick();
    expect(memory.rows[0].endedAt).not.toBeNull();
    expect(said).toEqual([]);
    expect(published).toEqual([]);
  });

  it('stores a break that is over already, without announcing it, and ends it', async () => {
    const service = make();
    clock += 200_000;
    await service.onBegin(begin(START, 30)); // came late: over since 170 seconds
    expect(said).toEqual([]);
    await service.tick();
    expect(published).toEqual(['ad.end']);
    expect(said).toEqual([]);
  });

  it('warns once per scheduled ad, also across a restart', async () => {
    twitch.adSchedule.mockResolvedValue({
      nextAdAt: new Date(START + 50_000).toISOString(),
      durationSeconds: 60,
    });
    const service = make();
    await service.tick();
    await service.tick();
    await make().tick();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('50');
    expect(published).toEqual(['ad.warning']);
  });

  it('does not warn about an ad further away than the lead time', async () => {
    twitch.adSchedule.mockResolvedValue({
      nextAdAt: new Date(START + 600_000).toISOString(),
      durationSeconds: 60,
    });
    await make().tick();
    expect(said).toEqual([]);
  });

  it('keeps the error for the dashboard when the schedule cannot be read', async () => {
    twitch.adSchedule.mockRejectedValue(new Error('missing scope'));
    const service = make();
    await service.tick();
    expect((await service.state()).scheduleError).toBe('missing scope');
  });

  it('publishes ad.warning with chat messages off, and says nothing', async () => {
    enabled = false;
    twitch.adSchedule.mockResolvedValue({
      nextAdAt: new Date(START + 50_000).toISOString(),
      durationSeconds: 60,
    });
    await make().tick();
    expect(published).toEqual(['ad.warning']);
    expect(said).toEqual([]);
  });

  it('treats a scheduled time that moved by seconds as the same ad', async () => {
    const at = (ms: number) => ({ nextAdAt: new Date(ms).toISOString(), durationSeconds: 60 });
    twitch.adSchedule.mockResolvedValueOnce(at(START + 50_000));
    await make().tick();
    twitch.adSchedule.mockResolvedValue(at(START + 58_000));
    await make().tick();
    expect(published).toEqual(['ad.warning']);
    clock += 30 * 60_000;
    twitch.adSchedule.mockResolvedValue(at(clock + 40_000));
    await make().tick();
    expect(published).toEqual(['ad.warning', 'ad.warning']);
  });

  it('begins only once the break is stored: before that a second try is safe', async () => {
    const began = vi.fn();
    const insert = memory.store.insert;
    memory.store.insert = async () => {
      throw new Error('database away');
    };
    await expect(make().onBegin(begin(START, 60), began)).rejects.toThrow('database away');
    expect(began).not.toHaveBeenCalled();

    memory.store.insert = insert;
    await make().onBegin(begin(START, 60), began);
    expect(began).toHaveBeenCalledTimes(1);
  });
});
