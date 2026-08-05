import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as gameState from '../../game-state.js';
import * as repo from '../../repo.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';

const fakeDb = {} as Database;
const publish = vi.fn().mockResolvedValue(1);
const fakePublisher = { publish } as unknown as Redis;

registerBuiltinSteps({ db: fakeDb, publisher: fakePublisher, wsBroadcast: vi.fn() });

function makeEvent(args: string[] = [], userLevel?: string): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: { args, userLevel },
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function publishedCommands(): Array<{ target: string; type: string; payload: unknown }> {
  return publish.mock.calls.map((call) => JSON.parse(call[1] as string));
}

function lastChatMessage(): string | undefined {
  const chatCall = publishedCommands()
    .reverse()
    .find((c) => c.type === 'chat.send') as { payload: { message: string } } | undefined;
  return chatCall?.payload.message;
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
  vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
  vi.spyOn(Math, 'random').mockReturnValue(0.1);
});

describe('game.8ball', () => {
  const step = actionStepRegistry.get('game.8ball')!;

  it('replies with one of the canned responses', async () => {
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toMatch(/^🎱 /);
    expect(result.ok).toBe(true);
  });
});

describe('game.roulette', () => {
  const step = actionStepRegistry.get('game.roulette')!;

  it('replies with usage for a missing/non-numeric amount', async () => {
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('Usage: !roulette <amount>');
  });

  it('refuses when the viewer cannot afford the bet', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(10);
    await step.execute(makeContext(makeEvent(['50'])), {});
    expect(lastChatMessage()).toBe('You only have 10 points.');
  });

  it('doubles the bet on a win (random < 0.5)', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(150);
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const result = await step.execute(makeContext(makeEvent(['50'])), {});
    expect(repo.adjustLoyaltyBalance).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'someviewer',
      50,
      'roulette',
    );
    expect(lastChatMessage()).toBe('🎰 someviewer won 50 points! Balance: 150.');
    expect(result).toEqual({ ok: true, output: { won: true, balance: 150 } });
  });

  it('loses the bet on a loss (random >= 0.5)', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(50);
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    await step.execute(makeContext(makeEvent(['50'])), {});
    expect(repo.adjustLoyaltyBalance).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'someviewer',
      -50,
      'roulette',
    );
    expect(lastChatMessage()).toBe('🎰 someviewer lost 50 points. Balance: 50.');
  });
});

describe('game.raid', () => {
  const step = actionStepRegistry.get('game.raid')!;

  it('announces a targeted raid, stripping a leading @', async () => {
    await step.execute(makeContext(makeEvent(['@othersstream'])), {});
    expect(lastChatMessage()).toBe("🚨 someviewer is leading a raid on othersstream! Let's go! 🚨");
  });

  it('announces an untargeted raid when no target is given', async () => {
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('🚨 someviewer is starting a raid! 🚨');
  });
});

describe('game.duel', () => {
  const step = actionStepRegistry.get('game.duel')!;

  it('replies with usage for missing target/amount', async () => {
    await step.execute(makeContext(makeEvent(['othername'])), {});
    expect(lastChatMessage()).toBe('Usage: !duel <user> <amount>');
  });

  it('refuses to let a viewer duel themselves', async () => {
    await step.execute(makeContext(makeEvent(['SomeViewer', '10'])), {});
    expect(lastChatMessage()).toBe("You can't duel yourself.");
  });

  it('refuses when the challenger cannot afford the stake', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(5);
    await step.execute(makeContext(makeEvent(['othername', '10'])), {});
    expect(lastChatMessage()).toBe('You only have 5 points.');
  });

  it('reports when the target has never chatted', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['othername', '10'])), {});
    expect(lastChatMessage()).toBe("othername hasn't chatted yet — can't duel them.");
  });

  it('issues a challenge when the target has no pending duel', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'twitch',
      userId: 'u2',
      username: 'othername',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(gameState, 'createDuelChallenge').mockResolvedValue(true);
    await step.execute(makeContext(makeEvent(['othername', '10'])), {});
    expect(gameState.createDuelChallenge).toHaveBeenCalledWith(fakePublisher, 'twitch', 'u2', {
      challengerId: 'u1',
      challengerUsername: 'someviewer',
      amount: 10,
    });
    expect(lastChatMessage()).toMatch(
      /^⚔️ someviewer challenges othername to a duel for 10 points!/,
    );
  });

  it('refuses when the target already has a pending duel', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'twitch',
      userId: 'u2',
      username: 'othername',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(gameState, 'createDuelChallenge').mockResolvedValue(false);
    await step.execute(makeContext(makeEvent(['othername', '10'])), {});
    expect(lastChatMessage()).toBe('othername already has a pending duel — try again in a bit.');
  });
});

describe('game.duel_accept / game.duel_decline', () => {
  const acceptStep = actionStepRegistry.get('game.duel_accept')!;
  const declineStep = actionStepRegistry.get('game.duel_decline')!;

  it('reports when there is no pending duel challenge', async () => {
    vi.spyOn(gameState, 'takeDuelChallenge').mockResolvedValue(null);
    await acceptStep.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe("You don't have a pending duel challenge.");
  });

  it('lets the target decline the duel', async () => {
    vi.spyOn(gameState, 'takeDuelChallenge').mockResolvedValue({
      challengerId: 'u2',
      challengerUsername: 'challenger',
      amount: 10,
    });
    await declineStep.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('someviewer declined the duel.');
  });

  it('cancels the duel when either side no longer has enough points', async () => {
    vi.spyOn(gameState, 'takeDuelChallenge').mockResolvedValue({
      challengerId: 'u2',
      challengerUsername: 'challenger',
      amount: 100,
    });
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(10);
    await acceptStep.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe(
      'Duel cancelled — one of you no longer has 100 points available.',
    );
  });

  it('resolves the duel and transfers the stake to the winner', async () => {
    vi.spyOn(gameState, 'takeDuelChallenge').mockResolvedValue({
      challengerId: 'u2',
      challengerUsername: 'challenger',
      amount: 10,
    });
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'transferLoyaltyPoints').mockResolvedValue({ fromBalance: 90, toBalance: 110 });
    vi.spyOn(Math, 'random').mockReturnValue(0.1); // challenger wins
    const result = await acceptStep.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe(
      '⚔️ challenger wins the duel and takes 10 points from someviewer!',
    );
    expect(result).toEqual({ ok: true, output: { winner: 'u2', amount: 10 } });
  });

  it('reports when the transfer fails despite the balance check', async () => {
    vi.spyOn(gameState, 'takeDuelChallenge').mockResolvedValue({
      challengerId: 'u2',
      challengerUsername: 'challenger',
      amount: 10,
    });
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'transferLoyaltyPoints').mockResolvedValue(null);
    vi.spyOn(Math, 'random').mockReturnValue(0.9); // target wins, so loser is challenger
    await acceptStep.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('Duel cancelled — challenger no longer has enough points.');
  });
});

describe('game.votekick', () => {
  const step = actionStepRegistry.get('game.votekick')!;

  it('replies with usage for a missing target', async () => {
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('Usage: !votekick <user>');
  });

  it('refuses to let a viewer votekick themselves', async () => {
    await step.execute(makeContext(makeEvent(['SomeViewer'])), {});
    expect(lastChatMessage()).toBe("You can't votekick yourself.");
  });

  it('refuses to votekick the connected streamer account', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue('thestreamer');
    await step.execute(makeContext(makeEvent(['TheStreamer'])), {});
    expect(lastChatMessage()).toBe("Can't votekick the streamer.");
  });

  it('reports when the target has never chatted', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['ghost'])), {});
    expect(lastChatMessage()).toBe("ghost hasn't chatted yet — can't votekick them.");
  });

  it('reports the running vote count below threshold', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'twitch',
      userId: 'u2',
      username: 'othername',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'getVotekickSettings').mockResolvedValue({
      threshold: 5,
      windowSeconds: 60,
      timeoutSeconds: 300,
    });
    vi.spyOn(gameState, 'recordVotekickVote').mockResolvedValue(2);
    const result = await step.execute(makeContext(makeEvent(['othername'])), {});
    expect(lastChatMessage()).toBe('Votekick against othername: 2/5 votes.');
    expect(result).toEqual({ ok: true, output: { votes: 2, passed: false } });
  });

  it('times out the target and clears state once the threshold is reached', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'twitch',
      userId: 'u2',
      username: 'othername',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'getVotekickSettings').mockResolvedValue({
      threshold: 2,
      windowSeconds: 60,
      timeoutSeconds: 300,
    });
    vi.spyOn(gameState, 'recordVotekickVote').mockResolvedValue(2);
    vi.spyOn(gameState, 'clearVotekick').mockResolvedValue(undefined);
    const result = await step.execute(makeContext(makeEvent(['othername'])), {});
    expect(gameState.clearVotekick).toHaveBeenCalledWith(fakePublisher, 'twitch', 'u2');
    const timeoutCmd = publishedCommands().find((c) => c.type === 'mod.timeout');
    expect(timeoutCmd).toEqual({
      target: 'twitch',
      type: 'mod.timeout',
      payload: { userId: 'u2', durationSeconds: 300, reason: 'votekick' },
    });
    expect(lastChatMessage()).toBe('🗳️ Votekick against othername passed! Timed out.');
    expect(result).toEqual({ ok: true, output: { votes: 2, passed: true } });
  });
});

describe('game.bingo_new', () => {
  const step = actionStepRegistry.get('game.bingo_new')!;

  it('refuses for a non-mod/broadcaster caller', async () => {
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('Only mods can start a new bingo board.');
  });

  it('reports when there are not enough phrases configured', async () => {
    vi.spyOn(repo, 'drawBingoBoard').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent([], 'moderator')), {});
    expect(lastChatMessage()).toBe(
      'Not enough bingo phrases configured — add some on the dashboard first.',
    );
  });

  it('draws a new board and pushes it to the overlay', async () => {
    const board = Array.from({ length: 25 }, (_, i) => ({ text: `phrase ${i}`, marked: i === 12 }));
    vi.spyOn(repo, 'drawBingoBoard').mockResolvedValue(board);
    const result = await step.execute(makeContext(makeEvent([], 'broadcaster')), {});
    expect(publishedCommands()).toContainEqual({
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: 'bingo', type: 'bingo.new', data: { squares: board } },
    });
    expect(lastChatMessage()).toBe('🎉 New bingo board! Use !bingo <n> to mark a square.');
    expect(result).toEqual({ ok: true, output: { squares: board } });
  });
});

describe('game.bingo_mark', () => {
  const step = actionStepRegistry.get('game.bingo_mark')!;

  it('refuses for a non-mod/broadcaster caller', async () => {
    await step.execute(makeContext(makeEvent(['1'])), {});
    expect(lastChatMessage()).toBe('Only mods can mark the bingo board.');
  });

  it('replies with usage for an out-of-range square number', async () => {
    await step.execute(makeContext(makeEvent(['99'], 'moderator')), {});
    expect(lastChatMessage()).toBe('Usage: !bingo <1-25>');
  });

  it('refuses to mark the free center square', async () => {
    await step.execute(makeContext(makeEvent(['13'], 'moderator')), {});
    expect(lastChatMessage()).toBe('That square is already free.');
  });

  it('reports when there is no active board', async () => {
    vi.spyOn(repo, 'markBingoSquare').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['1'], 'moderator')), {});
    expect(lastChatMessage()).toBe('No active bingo board — start one with !bingonew.');
  });

  it('marks a square and pushes an update when no bingo yet', async () => {
    const squares = Array.from({ length: 25 }, () => ({ text: 'x', marked: false }));
    squares[0] = { text: 'x', marked: true };
    vi.spyOn(repo, 'markBingoSquare').mockResolvedValue(squares);
    const result = await step.execute(makeContext(makeEvent(['1'], 'moderator')), {});
    expect(publishedCommands()).toContainEqual({
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: 'bingo', type: 'bingo.mark', data: { squares } },
    });
    expect(lastChatMessage()).toBe('Marked square 1.');
    expect(result).toEqual({ ok: true, output: { squares, bingo: false } });
  });

  it('announces a win and pushes bingo.win once a row/column/diagonal completes', async () => {
    // Complete the top row (indexes 0-4); square 5 (index 4) is the one just marked.
    const squares = Array.from({ length: 25 }, (_, i) => ({
      text: `x${i}`,
      marked: i < 5,
    }));
    vi.spyOn(repo, 'markBingoSquare').mockResolvedValue(squares);
    const result = await step.execute(makeContext(makeEvent(['5'], 'moderator')), {});
    expect(publishedCommands()).toContainEqual({
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: 'bingo', type: 'bingo.win', data: { squares } },
    });
    expect(lastChatMessage()).toBe('🎉 BINGO! We have a winner!');
    expect(result).toEqual({ ok: true, output: { squares, bingo: true } });
  });
});
