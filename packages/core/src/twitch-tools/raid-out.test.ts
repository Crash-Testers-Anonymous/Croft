import { beforeEach, describe, expect, it } from 'vitest';
import { type Raid, RaidService, type RaidStore } from './raid-out.js';
import { raidSettingsSchema } from './settings.js';
import { fakeTwitch } from './test-fakes.js';
import { TwitchError } from './twitch-api.js';

function memoryStore() {
  const rows: Raid[] = [];
  const votes = new Map<string, { raidId: number; choice: number }>();
  const store: RaidStore = {
    async latest() {
      const row = rows.at(-1);
      return row ? { ...row } : null;
    },
    async insert(raid) {
      if (raid.status === 'voting' && rows.some((r) => r.status === 'voting')) return null;
      const row = { ...raid, id: rows.length + 1, updatedAt: new Date(clock) };
      rows.push(row);
      return { ...row };
    },
    async move(id, from, patch) {
      const row = rows.find((r) => r.id === id);
      if (row?.status !== from) return false;
      Object.assign(row, patch, { updatedAt: new Date(clock) });
      return true;
    },
    async vote(raidId, platform, userId, choice) {
      votes.set(`${raidId}:${platform}:${userId}`, { raidId, choice });
    },
    async tally(raidId) {
      const counts = new Map<number, number>();
      for (const v of votes.values()) {
        if (v.raidId === raidId) counts.set(v.choice, (counts.get(v.choice) ?? 0) + 1);
      }
      return counts;
    },
  };
  return { store, rows };
}

const channel = (login: string, viewers: number) => ({
  userId: `id-${login}`,
  login,
  name: login.toUpperCase(),
  game: 'Art',
  title: 't',
  viewers,
});

let clock = 0;

describe('RaidService', () => {
  let twitch: ReturnType<typeof fakeTwitch>;
  let memory: ReturnType<typeof memoryStore>;
  let said: string[];
  let service: RaidService;

  beforeEach(() => {
    clock = 1_000_000;
    twitch = fakeTwitch();
    twitch.followedLive.mockResolvedValue([channel('small', 3), channel('big', 90)]);
    memory = memoryStore();
    said = [];
    service = new RaidService({
      store: memory.store,
      settings: async () => raidSettingsSchema.parse({}),
      twitch,
      say: async (m) => {
        said.push(m);
      },
      now: () => clock,
    });
  });

  it('lists live channels by viewers', async () => {
    expect((await service.followedLive()).map((c) => c.login)).toEqual(['big', 'small']);
  });

  it('raids the channel chat voted for, once', async () => {
    await service.startVote();
    expect(said[0]).toContain('1. BIG');
    await service.vote('twitch', 'a', '2');
    await service.vote('youtube', 'b', '2');
    await service.vote('twitch', 'c', '1');
    clock += 61_000;
    await Promise.all([service.tick(), service.tick()]);
    expect(twitch.startRaid).toHaveBeenCalledTimes(1);
    expect(twitch.startRaid).toHaveBeenCalledWith('id-small');
    expect(memory.rows[0].status).toBe('started');
  });

  it('counts one vote per viewer and ignores nonsense', async () => {
    await service.startVote();
    expect(await service.vote('twitch', 'a', '1')).toBe(true);
    expect(await service.vote('twitch', 'a', '2')).toBe(true);
    expect(await service.vote('twitch', 'b', '9')).toBe(false);
    expect(await service.vote('twitch', 'b', 'x')).toBe(false);
    expect(await service.vote('twitch', 'b', undefined)).toBe(false);
    expect((await service.state()).votes).toEqual([0, 1]);
  });

  it('does not raid when nobody voted', async () => {
    await service.startVote();
    clock += 61_000;
    await service.tick();
    expect(twitch.startRaid).not.toHaveBeenCalled();
    expect(memory.rows[0].status).toBe('cancelled');
  });

  it('does not act on a vote that ran out while Croft was down', async () => {
    await service.startVote();
    await service.vote('twitch', 'a', '1');
    clock += 60 * 60_000;
    await service.tick();
    expect(twitch.startRaid).not.toHaveBeenCalled();
    expect(memory.rows[0].status).toBe('cancelled');
  });

  it('refuses a second vote and a vote with one candidate', async () => {
    await service.startVote();
    await expect(service.startVote()).rejects.toThrow('already open');
    twitch.followedLive.mockResolvedValue([channel('big', 1)]);
    await expect(service.startVote()).rejects.toThrow('at least 2');
  });

  it('reports a failed raid and posts no raid message', async () => {
    twitch.startRaid.mockRejectedValue(new Error('The channel does not accept raids'));
    await expect(service.raid('@Big')).rejects.toThrow('does not accept raids');
    expect(said).toHaveLength(1);
    expect(memory.rows[0].status).toBe('failed');
  });

  it('cancels a raid only while Twitch is still counting down', async () => {
    await service.raid('big');
    expect(await service.cancel()).toBe(true);
    expect(twitch.cancelRaid).toHaveBeenCalledTimes(1);
    await service.raid('big');
    clock += 3 * 60_000;
    expect(await service.cancel()).toBe(false);
  });

  it('rejects a bad channel name without asking Twitch', async () => {
    await expect(service.raid('not a name')).rejects.toThrow('not a Twitch channel name');
    expect(twitch.findUser).not.toHaveBeenCalled();
  });

  it('closes a vote when the stream ends', async () => {
    await service.startVote();
    await service.onOffline();
    expect(memory.rows[0].status).toBe('cancelled');
  });

  it('does not repeat a raid cut off by a restart, and can still cancel it', async () => {
    memory.rows.push({
      id: 1,
      status: 'starting',
      candidates: [channel('big', 1)],
      targetLogin: 'big',
      endsAt: null,
      error: null,
      updatedAt: new Date(clock),
    });
    await service.recover();
    expect(memory.rows[0]).toMatchObject({ status: 'started' });
    expect(twitch.startRaid).not.toHaveBeenCalled();
    expect(await service.cancel()).toBe(true);
  });

  it('does not let a second click or a vote hide a raid that is counting down', async () => {
    await service.raid('big');
    await expect(service.raid('small')).rejects.toThrow('counting down');
    await expect(service.startVote()).rejects.toThrow('counting down');
    expect(memory.rows).toHaveLength(1);
    expect(await service.cancel()).toBe(true);
  });

  const silence = () => new TwitchError('The Twitch service did not answer.', false);

  it('checks a timed-out start instead of marking it failed', async () => {
    twitch.startRaid
      .mockRejectedValueOnce(silence())
      .mockRejectedValueOnce(
        new TwitchError('The broadcaster is already in the process of raiding.', true),
      );
    await service.raid('big');
    expect(memory.rows[0].status).toBe('started');
    expect(said).toHaveLength(2);
  });

  it('keeps Cancel working when Twitch never answers', async () => {
    twitch.startRaid.mockRejectedValue(silence());
    await service.raid('big');
    expect(memory.rows[0]).toMatchObject({ status: 'started' });
    expect(said).toEqual([]);
    expect(await service.cancel()).toBe(true);
    expect(twitch.cancelRaid).toHaveBeenCalledTimes(1);
  });
});
