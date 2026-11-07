import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as repo from '../../repo.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';

const fakeDb = {} as Database;
const publish = vi.fn().mockResolvedValue(1);
const fakePublisher = { publish } as unknown as Redis;

registerBuiltinSteps({ db: fakeDb, publisher: fakePublisher, wsBroadcast: vi.fn() });

function makeEvent(
  overrides: Partial<StreamEvent> = {},
  args: string[] = [],
  userLevel?: string,
): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: { args, userLevel },
    ...overrides,
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function publishedCommands(): Array<{ target: string; type: string; payload: unknown }> {
  return publish.mock.calls.map((call) => JSON.parse(call[1] as string));
}

function overlayPayloads(overlay: string, type: string): unknown[] {
  return publishedCommands()
    .filter((c) => c.type === 'overlay.trigger')
    .map((c) => c.payload as { overlay: string; type: string; data: unknown })
    .filter((p) => p.overlay === overlay && p.type === type)
    .map((p) => p.data);
}

function lastChatMessage(): string | undefined {
  const chatCall = publishedCommands()
    .reverse()
    .find((c) => c.type === 'chat.send') as { payload: { message: string } } | undefined;
  return chatCall?.payload.message;
}

const raffleBase = {
  id: 1,
  name: 'Giveaway',
  status: 'open' as const,
  winnerCount: 1,
  subMultiplier: 1,
  entryCost: null,
  durationSeconds: null,
  endsAt: null,
  startedAt: new Date(),
  endedAt: null,
  winnerMessage: 'Congrats {winners}!',
  createdAt: new Date(),
};

const pollBase = {
  id: 1,
  question: 'Best game?',
  status: 'open' as const,
  options: ['A', 'B'],
  allowMultiple: false,
  subMultiplier: 1,
  durationSeconds: null,
  endsAt: null,
  startedAt: new Date(),
  endedAt: null,
  createdAt: new Date(),
};

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
  vi.spyOn(repo, 'getRafflePollSettings').mockResolvedValue({
    raffleEnterAliases: ['raffle'],
    pollVoteAliases: ['vote'],
  });
});

describe('raffle.create', () => {
  const step = actionStepRegistry.get('raffle.create')!;

  it('creates a raffle and announces it in chat + overlay', async () => {
    vi.spyOn(repo, 'createRaffle').mockResolvedValue(raffleBase);
    await step.execute(makeContext(makeEvent()), { name: 'Giveaway' });
    expect(overlayPayloads('raffle', 'raffle.open')).toEqual([
      {
        id: 1,
        name: 'Giveaway',
        winnerCount: 1,
        entryCost: null,
        endsAt: null,
        aliases: ['raffle'],
        entries: 0,
      },
    ]);
    expect(lastChatMessage()).toMatch(/Raffle "Giveaway" is open! Type !raffle to enter\./);
  });

  it('mentions the entry cost when one is configured', async () => {
    vi.spyOn(repo, 'createRaffle').mockResolvedValue({ ...raffleBase, entryCost: 50 });
    await step.execute(makeContext(makeEvent()), { name: 'Giveaway', entryCost: 50 });
    expect(lastChatMessage()).toMatch(/Cost: 50 points\.$/);
  });

  it('refuses to open a second raffle while one is already open', async () => {
    vi.spyOn(repo, 'createRaffle').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), { name: 'Giveaway' });
    expect(lastChatMessage()).toBe('A raffle is already open.');
  });
});

describe('raffle.enter', () => {
  const step = actionStepRegistry.get('raffle.enter')!;

  it('does nothing when there is no open raffle', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(null);
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(result).toEqual({ ok: true });
    expect(publish).not.toHaveBeenCalled();
  });

  it('enters a free raffle and announces the running entry count', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(raffleBase);
    vi.spyOn(repo, 'addRaffleEntry').mockResolvedValue({ ok: true });
    vi.spyOn(repo, 'getRaffleEntries').mockResolvedValue([{} as never, {} as never]);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("someviewer, you're entered! 2 total entrants.");
  });

  it('deducts the entry cost when the raffle requires points', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue({ ...raffleBase, entryCost: 50 });
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(50);
    vi.spyOn(repo, 'addRaffleEntry').mockResolvedValue({ ok: true });
    vi.spyOn(repo, 'getRaffleEntries').mockResolvedValue([{} as never]);
    await step.execute(makeContext(makeEvent()), {});
    expect(repo.adjustLoyaltyBalance).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'someviewer',
      -50,
      'raffle-entry',
    );
  });

  it('refuses entry when the viewer cannot afford the entry cost', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue({ ...raffleBase, entryCost: 50 });
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(10);
    const adjustSpy = vi.spyOn(repo, 'adjustLoyaltyBalance');
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('someviewer, you need 50 points to enter.');
    expect(adjustSpy).not.toHaveBeenCalled();
  });

  it('tells a viewer who already entered', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(raffleBase);
    vi.spyOn(repo, 'addRaffleEntry').mockResolvedValue({ ok: false, error: 'Already entered.' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("someviewer, you're already entered.");
  });

  it('does not charge the entry cost again for a viewer who already entered', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue({ ...raffleBase, entryCost: 50 });
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    const adjustSpy = vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(50);
    vi.spyOn(repo, 'addRaffleEntry').mockResolvedValue({ ok: false, error: 'Already entered.' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("someviewer, you're already entered.");
    expect(adjustSpy).not.toHaveBeenCalled();
  });

  it('applies the sub multiplier as entry weight for subscribers', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue({ ...raffleBase, subMultiplier: 3 });
    const addSpy = vi.spyOn(repo, 'addRaffleEntry').mockResolvedValue({ ok: true });
    vi.spyOn(repo, 'getRaffleEntries').mockResolvedValue([{} as never]);
    await step.execute(makeContext(makeEvent({}, [], 'subscriber')), {});
    expect(addSpy).toHaveBeenCalledWith(fakeDb, 1, expect.objectContaining({ weight: 3 }));
  });
});

describe('raffle.close', () => {
  const step = actionStepRegistry.get('raffle.close')!;

  it('reports when no raffle is open', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('No raffle is currently open.');
  });

  it('draws winners, closes the raffle, and announces the winner list', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(raffleBase);
    const entries = [
      {
        id: 1,
        raffleId: 1,
        platform: 'twitch',
        userId: 'u1',
        username: 'alice',
        displayName: 'Alice',
        weight: 1,
        enteredAt: new Date(),
      },
    ];
    vi.spyOn(repo, 'getRaffleEntries').mockResolvedValue(entries as never);
    vi.spyOn(repo, 'drawWeightedWinners').mockReturnValue(entries as never);
    vi.spyOn(repo, 'closeRaffle').mockResolvedValue({ ...raffleBase, status: 'closed' });
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('🎉 Raffle "Giveaway" winner: Alice. Congrats Alice!');
    expect(result).toEqual({ ok: true, output: { winners: entries } });
  });

  it('announces "no one" when there were no entries', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(raffleBase);
    vi.spyOn(repo, 'getRaffleEntries').mockResolvedValue([]);
    const drawSpy = vi.spyOn(repo, 'drawWeightedWinners');
    vi.spyOn(repo, 'closeRaffle').mockResolvedValue({ ...raffleBase, status: 'closed' });
    await step.execute(makeContext(makeEvent()), {});
    expect(drawSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toMatch(/^🎉 Raffle "Giveaway" winners: no one\. /);
  });
});

describe('raffle.cancel', () => {
  const step = actionStepRegistry.get('raffle.cancel')!;

  it('reports when no raffle is open', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('No raffle is currently open.');
  });

  it('cancels the open raffle and notifies chat + overlay', async () => {
    vi.spyOn(repo, 'getOpenRaffle').mockResolvedValue(raffleBase);
    vi.spyOn(repo, 'cancelRaffle').mockResolvedValue({ ...raffleBase, status: 'cancelled' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('Raffle "Giveaway" cancelled.');
    expect(overlayPayloads('raffle', 'raffle.cancel')).toEqual([{ id: 1, name: 'Giveaway' }]);
  });
});

describe('poll.create', () => {
  const step = actionStepRegistry.get('poll.create')!;

  it('creates a poll with at least 2 options', async () => {
    vi.spyOn(repo, 'createPoll').mockResolvedValue(pollBase);
    await step.execute(makeContext(makeEvent()), { question: 'Best game?', options: ['A', 'B'] });
    expect(lastChatMessage()).toBe('📊 Best game? 1. A 2. B — type !vote <number> to vote.');
  });

  it('refuses with fewer than 2 options', async () => {
    await step.execute(makeContext(makeEvent()), { question: 'q', options: ['A'] });
    expect(lastChatMessage()).toBe('A poll needs at least 2 options.');
  });

  it('refuses to open a second poll while one is already open', async () => {
    vi.spyOn(repo, 'createPoll').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), { question: 'q', options: ['A', 'B'] });
    expect(lastChatMessage()).toBe('A poll is already open.');
  });
});

describe('poll.vote', () => {
  const step = actionStepRegistry.get('poll.vote')!;

  it('does nothing when there is no open poll', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(null);
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(result).toEqual({ ok: true });
    expect(publish).not.toHaveBeenCalled();
  });

  it('rejects an out-of-range vote with a usage message', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    await step.execute(makeContext(makeEvent({}, ['5'])), {});
    expect(lastChatMessage()).toBe('someviewer, vote with a number between 1 and 2.');
  });

  it('records a valid vote and pushes updated totals to the overlay', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    vi.spyOn(repo, 'addPollVote').mockResolvedValue({ ok: true });
    vi.spyOn(repo, 'getPollVotes').mockResolvedValue([]);
    vi.spyOn(repo, 'computePollResults').mockReturnValue([1, 0]);
    await step.execute(makeContext(makeEvent({}, ['1'])), {});
    expect(repo.addPollVote).toHaveBeenCalledWith(
      fakeDb,
      1,
      expect.objectContaining({ optionIndex: 0, weight: 1 }),
    );
    expect(overlayPayloads('poll', 'poll.update')).toEqual([
      { id: 1, question: 'Best game?', options: ['A', 'B'], votes: [1, 0] },
    ]);
  });

  it('tells a viewer who already voted', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    vi.spyOn(repo, 'addPollVote').mockResolvedValue({ ok: false, error: 'Already voted.' });
    await step.execute(makeContext(makeEvent({}, ['1'])), {});
    expect(lastChatMessage()).toBe('someviewer, you already voted.');
  });
});

describe('poll.close', () => {
  const step = actionStepRegistry.get('poll.close')!;

  it('reports when no poll is open', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('No poll is currently open.');
  });

  it('announces the winning option', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    vi.spyOn(repo, 'getPollVotes').mockResolvedValue([]);
    vi.spyOn(repo, 'computePollResults').mockReturnValue([3, 1]);
    vi.spyOn(repo, 'closePoll').mockResolvedValue({ ...pollBase, status: 'closed' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('📊 Poll closed. Winner: A');
  });

  it('reports a tie across multiple options', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    vi.spyOn(repo, 'getPollVotes').mockResolvedValue([]);
    vi.spyOn(repo, 'computePollResults').mockReturnValue([2, 2]);
    vi.spyOn(repo, 'closePoll').mockResolvedValue({ ...pollBase, status: 'closed' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('📊 Poll closed. Winners (tie): A, B');
  });

  it('reports no votes when nobody voted', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    vi.spyOn(repo, 'getPollVotes').mockResolvedValue([]);
    vi.spyOn(repo, 'computePollResults').mockReturnValue([0, 0]);
    vi.spyOn(repo, 'closePoll').mockResolvedValue({ ...pollBase, status: 'closed' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('📊 Poll closed. No votes.');
  });
});

describe('poll.cancel', () => {
  const step = actionStepRegistry.get('poll.cancel')!;

  it('reports when no poll is open', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('No poll is currently open.');
  });

  it('cancels the open poll and notifies chat + overlay', async () => {
    vi.spyOn(repo, 'getOpenPoll').mockResolvedValue(pollBase);
    vi.spyOn(repo, 'cancelPoll').mockResolvedValue({ ...pollBase, status: 'cancelled' });
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('Poll "Best game?" cancelled.');
    expect(overlayPayloads('poll', 'poll.cancel')).toEqual([{ id: 1, question: 'Best game?' }]);
  });
});
