/** When a viewer step must stay quiet: hidden viewers, the reward title, repeated !lurk. */
import { DEFAULT_VIEWER_SETTINGS, type ViewerSettings } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  published: [] as Array<{ target: string; type: string; payload: Record<string, unknown> }>,
  checkIn: vi.fn(),
  endLurk: vi.fn(),
  claimWalkon: vi.fn(),
  findWalkon: vi.fn(),
}));

vi.mock('@streamtool/db', async (original) => ({
  ...(await original<typeof import('@streamtool/db')>()),
  getViewerSettings: async () => mocks.settings,
  getBlockedWords: async () => ['slur'],
  viewerBotFilter: async () => () => false,
}));
vi.mock('../../redis.js', () => ({
  publishCommand: async (_p: unknown, command: (typeof mocks.published)[number]) => {
    mocks.published.push(command);
  },
}));
vi.mock('../../repo.js', () => ({ getCurrencyLabel: async () => 'points' }));
vi.mock('../../viewer/checkin.js', () => ({ checkIn: mocks.checkIn }));
vi.mock('../../viewer/walkon.js', () => ({
  claimWalkon: mocks.claimWalkon,
  findWalkon: mocks.findWalkon,
  hasWalkon: async () => true,
}));
vi.mock('../../viewer/lurk.js', () => ({
  endLurk: mocks.endLurk,
  isLurking: async () => true,
  startLurk: vi.fn(),
  listLurkers: async () => [],
}));

import { actionStepRegistry } from '../registry.js';
import { registerViewerSteps } from './viewers.js';

registerViewerSteps({ db: {} as never, publisher: {} as never, wsBroadcast: () => {} });

function run(type: string, event: Partial<StreamEvent>) {
  const context = {
    event: {
      id: '1',
      timestamp: '2027-03-01T18:00:00Z',
      platform: 'twitch',
      type: 'chat.command',
      source: { userId: 'u1', username: 'alice', displayName: 'Alice' },
      data: {},
      ...event,
    },
  } as ActionStepContext;
  const step = actionStepRegistry.get(type);
  if (!step) throw new Error(`no step ${type}`);
  return step.execute(context, {});
}

const overlays = () => mocks.published.filter((c) => c.target === 'overlays');

beforeEach(() => {
  mocks.settings = { ...DEFAULT_VIEWER_SETTINGS } satisfies ViewerSettings;
  mocks.published.length = 0;
  mocks.checkIn.mockReset().mockResolvedValue({
    status: 'checked-in',
    streak: 1,
    best: 1,
    total: 1,
    bonus: 0,
  });
  mocks.endLurk.mockReset().mockResolvedValue(60_000);
  mocks.claimWalkon.mockReset().mockResolvedValue(null);
  mocks.findWalkon.mockReset().mockResolvedValue({ id: 1 });
});

describe('checkin.claim', () => {
  it('ignores a redeem unless its title matches the configured reward', async () => {
    const redeem = { type: 'redeem' as const, data: { rewardTitle: 'Hydrate' } };
    await run('checkin.claim', redeem);
    mocks.settings.rewardTitle = 'Check in';
    await run('checkin.claim', redeem);
    expect(mocks.checkIn).not.toHaveBeenCalled();
    await run('checkin.claim', { type: 'redeem', data: { rewardTitle: 'check IN' } });
    expect(mocks.checkIn).toHaveBeenCalledOnce();
  });

  it('checks a hidden viewer in without putting them on screen', async () => {
    mocks.settings.hiddenUsers = ['alice'];
    await run('checkin.claim', {});
    expect(mocks.checkIn).toHaveBeenCalledOnce();
    expect(overlays()).toEqual([]);
  });

  it('replies on Kick through the kick connector', async () => {
    await run('checkin.claim', { platform: 'kick' });
    expect(mocks.published.some((c) => c.target === 'kick' && c.type === 'chat.send')).toBe(true);
  });
});

describe('lurk.return', () => {
  it('does not treat !lurk itself as coming back', async () => {
    await run('lurk.return', { data: { command: 'lurk' } });
    expect(mocks.endLurk).not.toHaveBeenCalled();
  });

  it('does treat another command with "lurk" in its name as coming back', async () => {
    await run('lurk.return', { data: { command: 'unlurk' } });
    expect(mocks.endLurk).toHaveBeenCalledTimes(1);
  });

  it('shows no welcome on screen for a message with a blocked word', async () => {
    await run('lurk.return', { type: 'chat.message', data: { text: 'a slur' } });
    expect(overlays()[0].payload.data).toEqual({ entries: [] });
  });
});

describe('walkon.play', () => {
  it('does not use up the walk-on when the message may not be shown', async () => {
    await run('walkon.play', { type: 'chat.first_message', data: { text: 'slur' } });
    expect(mocks.claimWalkon).not.toHaveBeenCalled();
  });
});

describe('departure.show', () => {
  const sent = async (...args: string[]) => {
    mocks.published.length = 0;
    await run('departure.show', { data: { command: 'airport', args } });
    return overlays()[0].payload;
  };

  it('puts the typed name on the board, and takes the board away on "off"', async () => {
    expect(await sent('@Big', 'Bob')).toEqual({
      overlay: 'airport',
      type: 'departure.show',
      data: { name: 'Big Bob' },
    });
    expect(await sent('off')).toMatchObject({ overlay: 'airport', type: 'departure.hide' });
  });

  it('shows no name when none was typed or it has a blocked word', async () => {
    expect(await sent()).toMatchObject({ data: { name: 'Somebody' } });
    expect(await sent('slur')).toMatchObject({ data: { name: 'Somebody' } });
  });
});
