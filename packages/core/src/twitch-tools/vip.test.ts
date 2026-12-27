import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type VipSettings, vipSettingsSchema } from './settings.js';
import { fakeTwitch } from './test-fakes.js';
import { TwitchError } from './twitch-api.js';
import { duration, type TempVip, VipService, type VipStore } from './vip.js';

const HOUR = 3_600_000;

describe('VipService', () => {
  let clock: number;
  let rows: TempVip[];
  let store: VipStore;
  let twitch: ReturnType<typeof fakeTwitch>;
  let vips: Set<string>;
  let settings: VipSettings;
  let said: string[];
  let refundPoints: ReturnType<typeof vi.fn<() => Promise<void>>>;

  const open = () => rows.filter((r) => r.status === 'pending' || r.status === 'active');
  const viewer = (id: string, platform = 'twitch') => ({ platform, userId: id, username: id });
  const points = {
    kind: 'points',
    platform: 'twitch',
    userId: 'a',
    username: 'a',
    cost: 50,
  } as const;
  const make = () =>
    new VipService({
      store,
      settings: async () => settings,
      twitch,
      say: async (m) => {
        said.push(m);
      },
      hasScope: async () => true,
      refundPoints,
      now: () => clock,
    });

  beforeEach(() => {
    clock = 10_000_000;
    rows = [];
    said = [];
    vips = new Set();
    refundPoints = vi.fn(async () => {});
    settings = vipSettingsSchema.parse({ enabled: true, slots: 2, defaultMinutes: 60 });
    twitch = fakeTwitch();
    twitch.isVip.mockImplementation(async (id: string) => vips.has(id));
    twitch.addVip.mockImplementation(async (id: string) => {
      vips.add(id);
    });
    twitch.removeVip.mockImplementation(async (id: string) => {
      vips.delete(id);
    });
    store = {
      open: async () => open().map((r) => ({ ...r })),
      recent: async () => [],
      async insert(row) {
        const created: TempVip = {
          ...row,
          id: rows.length + 1,
          status: 'pending',
          lastError: null,
          grantedAt: new Date(clock),
        };
        rows.push(created);
        return { ...created };
      },
      async update(id, patch) {
        Object.assign(rows[id - 1], JSON.parse(JSON.stringify(patch)));
        if (patch.expiresAt) rows[id - 1].expiresAt = patch.expiresAt;
      },
    };
  });

  it('begins only once the VIP is stored, and before Twitch is asked', async () => {
    const began = vi.fn(() => expect(twitch.addVip).not.toHaveBeenCalled());
    const insert = store.insert;
    store.insert = async () => {
      throw new Error('database away');
    };
    await expect(make().grant(viewer('a'), { begin: began })).rejects.toThrow('database away');
    expect(began).not.toHaveBeenCalled();

    store.insert = insert;
    expect(await make().grant(viewer('a'), { begin: began })).toBe(true);
    expect(began).toHaveBeenCalledTimes(1);
  });

  it('gives VIP and takes it away on time, also after a restart', async () => {
    await make().grant(viewer('a'));
    expect(vips.has('a')).toBe(true);
    clock += HOUR - 1;
    await make().tick();
    expect(twitch.removeVip).not.toHaveBeenCalled();
    clock += 24 * HOUR;
    await make().tick();
    expect(vips.has('a')).toBe(false);
    expect(rows[0].status).toBe('removed');
  });

  it('keeps trying when Twitch refuses the removal', async () => {
    const service = make();
    await service.grant(viewer('a'));
    clock += 2 * HOUR;
    twitch.removeVip.mockRejectedValueOnce(new Error('down'));
    await service.tick();
    expect(rows[0]).toMatchObject({ status: 'active', lastError: 'down' });
    clock += 20_000;
    await service.tick();
    expect(rows[0].status).toBe('removed');
  });

  it('never takes over or removes a VIP it did not give', async () => {
    vips.add('a');
    const service = make();
    expect(await service.grant(viewer('a'), { refund: points })).toBe(false);
    expect(rows).toEqual([]);
    expect(refundPoints).toHaveBeenCalledWith(points);
    clock += 1000 * HOUR;
    await service.tick();
    expect(twitch.removeVip).not.toHaveBeenCalled();
  });

  it('forgets a VIP someone removed by hand, so a later manual one is safe', async () => {
    const service = make();
    await service.grant(viewer('a'));
    vips.delete('a');
    await service.onRemoved('a');
    expect(rows[0].status).toBe('revoked');
    vips.add('a');
    clock += 2 * HOUR;
    await service.tick();
    expect(twitch.removeVip).not.toHaveBeenCalled();
  });

  it('ignores a late removal event about an earlier VIP', async () => {
    const service = make();
    await service.grant(viewer('a'));
    await service.onRemoved('a');
    expect(rows[0].status).toBe('active');
  });

  it('stacks time up to the maximum, or refunds when stacking is off', async () => {
    settings.maxMinutes = 150;
    const service = make();
    await service.grant(viewer('a'));
    await service.grant(viewer('a'));
    expect(rows[0].expiresAt.getTime()).toBe(clock + 2 * HOUR);
    await service.grant(viewer('a'));
    expect(rows[0].expiresAt.getTime()).toBe(clock + 2.5 * HOUR);
    expect(await service.grant(viewer('a'), { refund: points })).toBe(false);
    settings.stacking = false;
    settings.maxMinutes = 10_000;
    expect(await service.grant(viewer('a'), { refund: points })).toBe(false);
    expect(refundPoints).toHaveBeenCalledTimes(2);
    expect(twitch.addVip).toHaveBeenCalledTimes(1);
  });

  it('respects the slot limit, also for two redemptions at once', async () => {
    const service = make();
    await service.grant(viewer('a'));
    const results = await Promise.all([service.grant(viewer('b')), service.grant(viewer('c'))]);
    expect(results).toEqual([true, false]);
  });

  it('refunds when off, on another platform, or when Twitch says no', async () => {
    const service = make();
    expect(await service.grant(viewer('a', 'youtube'), { refund: points })).toBe(false);
    twitch.addVip.mockRejectedValueOnce(new TwitchError('no VIP slots left', true));
    expect(await service.grant(viewer('a'), { refund: points })).toBe(false);
    settings.enabled = false;
    expect(await service.grant(viewer('a'), { refund: points })).toBe(false);
    expect(refundPoints).toHaveBeenCalledTimes(3);
    expect(open()).toEqual([]);
  });

  it('cancels or fulfils the channel point redemption', async () => {
    const refund = { kind: 'twitch', rewardId: 'r', redemptionId: 'x' } as const;
    const service = make();
    await service.grant(viewer('a'), { refund });
    expect(twitch.setRedemption).toHaveBeenLastCalledWith('r', 'x', 'fulfilled');
    await service.grant(viewer('b', 'kick'), { refund });
    expect(twitch.setRedemption).toHaveBeenLastCalledWith('r', 'x', 'canceled');
  });

  it('keeps the payment while Twitch has not answered, then settles it', async () => {
    const service = make();
    twitch.addVip.mockRejectedValueOnce(new TwitchError('timeout', false));
    await service.grant(viewer('a'), { refund: points });
    expect(rows[0].status).toBe('pending');
    expect(refundPoints).not.toHaveBeenCalled();
    clock += 2 * 60_000;
    await service.tick();
    expect(rows[0].status).toBe('removed');
    expect(refundPoints).toHaveBeenCalledTimes(1);
  });

  it('answers !checkvip, and only when switched on', async () => {
    const service = make();
    await service.grant(viewer('a'));
    await service.check(viewer('a'));
    await service.check(viewer('b'), '@a');
    await service.check(viewer('b'));
    expect(said.slice(1)).toEqual([
      '@a has VIP for another 1h.',
      '@a has VIP for another 1h.',
      '@b has no temporary VIP.',
    ]);
    said.length = 0;
    await service.check(viewer('b'), 'http://bad.example');
    expect(said).toEqual([]);
    settings.enabled = false;
    await service.check(viewer('a'));
    expect(said).toEqual([]);
  });

  it('writes durations for people', () => {
    expect(duration(90 * 60_000)).toBe('1h 30m');
    expect(duration(26 * HOUR)).toBe('1d 2h');
  });

  it('refunds "Remove now" on a grant that never happened', async () => {
    const service = make();
    twitch.addVip.mockRejectedValueOnce(new TwitchError('timeout', false));
    await service.grant(viewer('a'), { refund: points });
    await service.removeNow(1);
    expect(rows[0].status).toBe('removed');
    expect(refundPoints).toHaveBeenCalledWith(points);
    expect(twitch.removeVip).not.toHaveBeenCalled();
  });
});
