/** Raffles and polls opened for a limited time, and what the dashboard opens and closes. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  published: [] as { target: string; type: string; payload: Record<string, unknown> }[],
  raffle: null as Record<string, unknown> | null,
  poll: null as Record<string, unknown> | null,
}));
vi.mock('./redis.js', () => ({
  publishCommand: async (_p: unknown, command: (typeof mocks.published)[number]) => {
    mocks.published.push(command);
  },
}));
vi.mock('./repo.js', () => ({
  getRafflePollSettings: async () => ({ raffleEnterAliases: ['enter'], pollVoteAliases: ['vote'] }),
  getOpenRaffle: async () => mocks.raffle,
  getOpenPoll: async () => mocks.poll,
  createRaffle: async (_db: unknown, values: object) => ({ id: 1, ...values }),
  getRaffleEntries: async () => [{ username: 'ann', displayName: 'Ann', platform: 'twitch' }],
  drawWeightedWinners: (entries: unknown[]) => entries,
  closeRaffle: async () => mocks.raffle,
  getPollVotes: async () => [],
  computePollResults: () => [1, 3],
  closePoll: async () => mocks.poll,
}));

import { closeDue, openRaffle, sayEverywhere } from './raffles-polls.js';

const deps = { db: {} as never, publisher: {} as never };
const overlay = () =>
  mocks.published.filter((c) => c.type === 'overlay.trigger').map((c) => c.payload.type);
const chat = () => mocks.published.filter((c) => c.type === 'chat.send');

beforeEach(() => {
  mocks.published.length = 0;
  mocks.raffle = mocks.poll = null;
});

describe('closeDue', () => {
  const now = new Date('2027-01-01T12:00:00Z');
  const raffle = (endsAt: Date | null) => ({ id: 1, name: 'Key', winnerCount: 1, endsAt });

  it('draws a raffle when its time is up, on the overlay and in every chat', async () => {
    mocks.raffle = raffle(new Date(now.getTime() - 1));
    await closeDue(deps, now);
    expect(overlay()).toEqual(['raffle.winner', 'raffle.close']);
    expect(chat().map((c) => c.target)).toEqual(['twitch', 'youtube', 'tiktok', 'kick']);
    expect(chat()[0].payload.message).toBe('🎉 Raffle "Key" winner: Ann.');
  });

  it('closes a poll when its time is up', async () => {
    mocks.poll = { id: 2, question: 'Q', options: ['a', 'b'], endsAt: now };
    await closeDue(deps, now);
    expect(overlay()).toEqual(['poll.close']);
    expect(chat()[0].payload.message).toBe('📊 Poll closed. Winner: b');
  });

  it('leaves one alone that has time left or no limit', async () => {
    for (const endsAt of [new Date(now.getTime() + 1), null]) {
      mocks.raffle = raffle(endsAt);
      await closeDue(deps, now);
    }
    expect(mocks.published).toEqual([]);
  });
});

it('a raffle from the dashboard shows on the overlay and is announced', async () => {
  const opened = await openRaffle(deps, { name: 'Key', durationSeconds: 60 }, sayEverywhere(deps));
  expect(opened?.endsAt?.getTime()).toBeGreaterThan(Date.now() + 55_000);
  expect(overlay()).toEqual(['raffle.open']);
  expect(chat()[0].payload.message).toContain('Type !enter to enter.');
});
