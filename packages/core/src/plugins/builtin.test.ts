import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as repo from '../repo.js';
import { registerBuiltinSteps } from './builtin.js';
import { actionStepRegistry } from './registry.js';

const fakeDb = {} as Database;
const publish = vi.fn().mockResolvedValue(1);

// game.duel/game.duel_accept/game.duel_decline/game.votekick (see games.ts) talk directly to
// Redis via game-state.ts — SET NX / GET / DEL / SADD / EXPIRE / SCARD — rather than only ever
// publishing OutboundCommands, so the fake publisher needs to actually back those commands with
// real Map/Set semantics, not just a stub `publish`. Reset in beforeEach below so game-state
// tests don't leak state between tests.
const redisStrings = new Map<string, string>();
const redisSets = new Map<string, Set<string>>();
const fakePublisher = {
  publish,
  set: vi.fn(async (key: string, value: string, _ex: 'EX', _seconds: number, nx?: 'NX') => {
    if (nx === 'NX' && redisStrings.has(key)) return null;
    redisStrings.set(key, value);
    return 'OK';
  }),
  get: vi.fn(async (key: string) => redisStrings.get(key) ?? null),
  del: vi.fn(async (key: string) => {
    const had = redisStrings.delete(key) || redisSets.delete(key);
    return had ? 1 : 0;
  }),
  sadd: vi.fn(async (key: string, member: string) => {
    const set = redisSets.get(key) ?? new Set<string>();
    const isNew = !set.has(member);
    set.add(member);
    redisSets.set(key, set);
    return isNew ? 1 : 0;
  }),
  expire: vi.fn(async () => 1),
  scard: vi.fn(async (key: string) => redisSets.get(key)?.size ?? 0),
} as unknown as Redis;

registerBuiltinSteps({ db: fakeDb, publisher: fakePublisher, wsBroadcast: vi.fn() });

function makeEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'tiktok',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: {},
    ...overrides,
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return {
    event,
    getVariable: vi.fn(),
    setVariable: vi.fn(),
    emit: vi.fn(),
    log: vi.fn(),
  };
}

/** Every builtin chat-facing step ends by calling publishCommand(publisher, {type: 'chat.send', ...})
 * — this decodes the single most recent publish() call's JSON payload's message field. */
function lastChatMessage(): string {
  const lastCall = publish.mock.calls.at(-1);
  if (!lastCall) throw new Error('publisher.publish was never called');
  const command = JSON.parse(lastCall[1] as string);
  return command.payload.message;
}

/** stream.followage/stream.accountage don't reply in chat themselves — they publish an
 * OutboundCommand of a platform-specific type (twitch.followage, youtube.accountage, ...) for
 * that platform's own service to answer. This decodes the full command, not just a chat message. */
function lastPublishedCommand(): {
  target: string;
  type: string;
  payload: Record<string, unknown>;
} {
  const lastCall = publish.mock.calls.at(-1);
  if (!lastCall) throw new Error('publisher.publish was never called');
  return JSON.parse(lastCall[1] as string);
}

beforeEach(() => {
  publish.mockClear();
  redisStrings.clear();
  redisSets.clear();
  vi.restoreAllMocks();
});

describe('redeem.command', () => {
  const step = actionStepRegistry.get('redeem.command')!;

  it('lists redeemable items when called with no arguments', async () => {
    vi.spyOn(repo, 'listStoreItems').mockResolvedValue([
      {
        id: 1,
        name: 'Song Skip',
        cost: 50,
        description: null,
        enabled: true,
        fulfillmentType: 'manual',
        linkedActionId: null,
      },
      {
        id: 2,
        name: 'Shoutout',
        cost: 100,
        description: null,
        enabled: true,
        fulfillmentType: 'manual',
        linkedActionId: null,
      },
    ] as never);
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(lastChatMessage()).toBe('Redeemable: Song Skip (50), Shoutout (100)');
  });

  it('reports when there is nothing redeemable yet', async () => {
    vi.spyOn(repo, 'listStoreItems').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(lastChatMessage()).toBe('No redeemable items right now.');
  });

  it('reports when the named item does not exist', async () => {
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue(null);
    const redeemSpy = vi.spyOn(repo, 'redeemStoreItem');
    await step.execute(makeContext(makeEvent({ data: { args: ['Nonexistent', 'Item'] } })), {});
    expect(redeemSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe(
      'No item named "Nonexistent Item". Type !redeem to see what\'s available.',
    );
  });

  it('reports a redemption failure (e.g. insufficient points) without crashing', async () => {
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue({
      id: 1,
      name: 'Song Skip',
      cost: 50,
      description: null,
      enabled: true,
      fulfillmentType: 'manual',
      linkedActionId: null,
    } as never);
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({
      ok: false,
      error: 'Insufficient points.',
    });
    await step.execute(makeContext(makeEvent({ data: { args: ['Song', 'Skip'] } })), {});
    expect(lastChatMessage()).toBe('Insufficient points.');
  });

  it('confirms a successful redemption', async () => {
    const item = {
      id: 1,
      name: 'Song Skip',
      cost: 50,
      description: null,
      enabled: true,
      fulfillmentType: 'manual' as const,
      linkedActionId: null,
    };
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue(item as never);
    const redeemSpy = vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({ ok: true, item });
    await step.execute(
      makeContext(
        makeEvent({
          source: { userId: 'u1', username: 'redeemer', displayName: 'Redeemer' },
          data: { args: ['Song', 'Skip'] },
        }),
      ),
      {},
    );
    expect(redeemSpy).toHaveBeenCalledWith(fakeDb, 1, 'tiktok', 'u1', 'redeemer');
    expect(lastChatMessage()).toBe('redeemer redeemed Song Skip!');
  });

  it('reports a linkedActionId (for the executor to chain) when the item fulfillment is action_trigger', async () => {
    const item = {
      id: 1,
      name: 'Sound Alert',
      cost: 25,
      description: null,
      enabled: true,
      fulfillmentType: 'action_trigger' as const,
      linkedActionId: 99,
    };
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue(item as never);
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({ ok: true, item });
    const result = await step.execute(
      makeContext(makeEvent({ data: { args: ['Sound', 'Alert'] } })),
      {},
    );
    expect(result.output).toEqual({ linkedActionId: 99 });
  });
});

describe('song.request', () => {
  const step = actionStepRegistry.get('song.request')!;

  it('rejects with no query instead of queuing an empty request', async () => {
    const addSpy = vi.spyOn(repo, 'addSongRequest');
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(addSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !songrequest <YouTube URL>');
  });

  it('rejects a query that is not a YouTube URL', async () => {
    const addSpy = vi.spyOn(repo, 'addSongRequest');
    await step.execute(makeContext(makeEvent({ data: { args: ['not', 'a', 'url'] } })), {});
    expect(addSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe("That doesn't look like a YouTube URL.");
  });

  it('queues a valid YouTube URL, dispatches media.play, and reports queue position', async () => {
    const addSpy = vi.spyOn(repo, 'addSongRequest').mockResolvedValue({ ok: true, position: 3 });
    await step.execute(
      makeContext(
        makeEvent({
          platform: 'twitch',
          source: { userId: 'u1', username: 'requester', displayName: 'Requester' },
          data: { args: ['https://www.youtube.com/watch?v=abc123'] },
        }),
      ),
      {},
    );
    expect(addSpy).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'requester',
      'https://www.youtube.com/watch?v=abc123',
      0,
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands).toContainEqual({
      target: 'tts',
      type: 'media.play',
      payload: {
        url: 'https://www.youtube.com/watch?v=abc123',
        from: { platform: 'twitch', userId: 'u1' },
      },
    });
    expect(lastChatMessage()).toBe("Queued! You're #3 in the song queue.");
  });

  it('reports a queuing failure (e.g. insufficient points, once cost > 0 is configurable) without dispatching playback', async () => {
    vi.spyOn(repo, 'addSongRequest').mockResolvedValue({
      ok: false,
      error: 'Insufficient points.',
    });
    await step.execute(makeContext(makeEvent({ data: { args: ['https://youtu.be/abc123'] } })), {});
    expect(lastChatMessage()).toBe('Insufficient points.');
  });
});

describe('song.skip', () => {
  const step = actionStepRegistry.get('song.skip')!;

  it('dispatches queue.skip to the tts target and confirms in chat', async () => {
    await step.execute(makeContext(makeEvent()), {});
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands).toContainEqual({ target: 'tts', type: 'queue.skip', payload: {} });
    expect(lastChatMessage()).toBe('Skipped.');
  });
});

describe('quote.command', () => {
  const step = actionStepRegistry.get('quote.command')!;

  it('replies with a random quote', async () => {
    vi.spyOn(repo, 'getRandomQuote').mockResolvedValue({ id: 3, text: 'hello world' });
    const result = await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(result.ok).toBe(true);
    expect(lastChatMessage()).toBe('Quote #3: hello world');
  });

  it('replies with a specific quote by number', async () => {
    const getByIdSpy = vi
      .spyOn(repo, 'getQuoteById')
      .mockResolvedValue({ id: 7, text: 'specific one' });
    await step.execute(makeContext(makeEvent({ data: { args: ['7'] } })), {});
    expect(getByIdSpy).toHaveBeenCalledWith(fakeDb, 7);
    expect(lastChatMessage()).toBe('Quote #7: specific one');
  });

  it('reports when a requested quote number does not exist', async () => {
    vi.spyOn(repo, 'getQuoteById').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ data: { args: ['99'] } })), {});
    expect(lastChatMessage()).toBe('No quote #99.');
  });

  it('reports when there are no quotes yet and none was requested by number', async () => {
    vi.spyOn(repo, 'getRandomQuote').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(lastChatMessage()).toBe('No quotes yet — add one with !quote add <text>');
  });

  it('adds a quote from "!quote add <text>", using the caller as addedBy', async () => {
    const addSpy = vi.spyOn(repo, 'addQuote').mockResolvedValue({ id: 12, text: 'a new one' });
    await step.execute(makeContext(makeEvent({ data: { args: ['add', 'a', 'new', 'one'] } })), {});
    expect(addSpy).toHaveBeenCalledWith(fakeDb, 'a new one', 'someviewer');
    expect(lastChatMessage()).toBe('Added quote #12.');
  });

  it('rejects "!quote add" with no text instead of adding an empty quote', async () => {
    const addSpy = vi.spyOn(repo, 'addQuote');
    await step.execute(makeContext(makeEvent({ data: { args: ['add'] } })), {});
    expect(addSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !quote add <text>');
  });

  it('deletes a quote by number on "!quote del <n>"', async () => {
    const deleteSpy = vi.spyOn(repo, 'deleteQuote').mockResolvedValue(true);
    await step.execute(makeContext(makeEvent({ data: { args: ['del', '5'] } })), {});
    expect(deleteSpy).toHaveBeenCalledWith(fakeDb, 5);
    expect(lastChatMessage()).toBe('Deleted quote #5.');
  });

  it('reports when deleting a quote number that does not exist', async () => {
    vi.spyOn(repo, 'deleteQuote').mockResolvedValue(false);
    await step.execute(makeContext(makeEvent({ data: { args: ['delete', '5'] } })), {});
    expect(lastChatMessage()).toBe('No quote #5.');
  });
});

describe('points.balance', () => {
  const step = actionStepRegistry.get('points.balance')!;

  it("reports the caller's own balance using the configured currency label", async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(150);
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('Gems');
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('SomeViewer: 150 Gems');
  });
});

describe('points.give', () => {
  const step = actionStepRegistry.get('points.give')!;

  it('rejects malformed usage without touching the ledger', async () => {
    const transferSpy = vi.spyOn(repo, 'transferLoyaltyPoints');
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    await step.execute(makeContext(makeEvent({ data: { args: ['@friend'] } })), {});
    expect(transferSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !give <user> <amount>');
  });

  it('refuses to let someone give points to themselves', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    await step.execute(makeContext(makeEvent({ data: { args: ['someviewer', '10'] } })), {});
    expect(lastChatMessage()).toBe("You can't give points to yourself.");
  });

  it('reports when the recipient has never earned any points', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ data: { args: ['newperson', '10'] } })), {});
    expect(lastChatMessage()).toBe("newperson hasn't earned any points yet.");
  });

  it('reports when the sender does not have enough to give', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 1,
      platform: 'tiktok',
      userId: 'u2',
      username: 'recipient',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'transferLoyaltyPoints').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ data: { args: ['recipient', '999'] } })), {});
    expect(lastChatMessage()).toBe("You don't have 999 points to give.");
  });

  it('confirms a successful transfer', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 1,
      platform: 'tiktok',
      userId: 'u2',
      username: 'recipient',
      balance: 5,
      updatedAt: new Date(),
    });
    const transferSpy = vi
      .spyOn(repo, 'transferLoyaltyPoints')
      .mockResolvedValue({ fromBalance: 40, toBalance: 15 });
    await step.execute(makeContext(makeEvent({ data: { args: ['recipient', '10'] } })), {});
    expect(transferSpy).toHaveBeenCalledWith(
      fakeDb,
      'tiktok',
      { userId: 'u1', username: 'someviewer' },
      { userId: 'u2', username: 'recipient' },
      10,
    );
    expect(lastChatMessage()).toBe('Gave 10 points to recipient.');
  });
});

describe('points.leaderboard', () => {
  const step = actionStepRegistry.get('points.leaderboard')!;

  it('renders a ranked list', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLeaderboard').mockResolvedValue([
      {
        id: 1,
        platform: 'tiktok',
        userId: 'u1',
        username: 'alice',
        balance: 200,
        updatedAt: new Date(),
      },
      {
        id: 2,
        platform: 'tiktok',
        userId: 'u2',
        username: 'bob',
        balance: 100,
        updatedAt: new Date(),
      },
    ]);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('Top points: 1. alice (200), 2. bob (100)');
  });

  it('reports when nobody has any points tracked yet', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLeaderboard').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('No points tracked yet.');
  });
});

describe('game.8ball', () => {
  const step = actionStepRegistry.get('game.8ball')!;

  it('replies with one of the fixed responses', async () => {
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(result.ok).toBe(true);
    expect(lastChatMessage()).toMatch(/^🎱 /);
  });
});

describe('game.roulette', () => {
  const step = actionStepRegistry.get('game.roulette')!;

  it('rejects a non-numeric or non-positive wager', async () => {
    const balanceSpy = vi.spyOn(repo, 'getLoyaltyBalance');
    await step.execute(makeContext(makeEvent({ data: { args: ['not-a-number'] } })), {});
    expect(balanceSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !roulette <amount>');
  });

  it("rejects a wager the caller can't cover", async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(5);
    const adjustSpy = vi.spyOn(repo, 'adjustLoyaltyBalance');
    await step.execute(makeContext(makeEvent({ data: { args: ['50'] } })), {});
    expect(adjustSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('You only have 5 points.');
  });

  it('adjusts the balance by +amount on a win, -amount on a loss', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    const adjustSpy = vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(150);

    vi.spyOn(Math, 'random').mockReturnValue(0.1); // < 0.5 → win
    await step.execute(makeContext(makeEvent({ data: { args: ['50'] } })), {});
    expect(adjustSpy).toHaveBeenCalledWith(fakeDb, 'tiktok', 'u1', 'someviewer', 50, 'roulette');
    expect(lastChatMessage()).toMatch(/^🎰 someviewer won 50 points! Balance: 150\.$/);

    vi.spyOn(Math, 'random').mockReturnValue(0.9); // >= 0.5 → loss
    adjustSpy.mockResolvedValue(50);
    await step.execute(makeContext(makeEvent({ data: { args: ['50'] } })), {});
    expect(adjustSpy).toHaveBeenLastCalledWith(
      fakeDb,
      'tiktok',
      'u1',
      'someviewer',
      -50,
      'roulette',
    );
    expect(lastChatMessage()).toMatch(/^🎰 someviewer lost 50 points\. Balance: 50\.$/);
  });
});

describe('game.raid', () => {
  const step = actionStepRegistry.get('game.raid')!;

  it('includes the target when one was given', async () => {
    await step.execute(makeContext(makeEvent({ data: { args: ['@othersteamer'] } })), {});
    expect(lastChatMessage()).toBe("🚨 someviewer is leading a raid on othersteamer! Let's go! 🚨");
  });

  it('falls back to a targetless hype message with no argument', async () => {
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(lastChatMessage()).toBe('🚨 someviewer is starting a raid! 🚨');
  });
});

describe('stream.uptime', () => {
  const step = actionStepRegistry.get('stream.uptime')!;

  it('reports how long the platform has been live', async () => {
    vi.spyOn(repo, 'getOpenSessionStartedAt').mockResolvedValue(new Date(Date.now() - 90 * 60_000));
    await step.execute(makeContext(makeEvent({ platform: 'twitch' })), {});
    expect(lastChatMessage()).toBe('Live for 1h 30m.');
  });

  it('reports not live when there is no open session for this platform', async () => {
    vi.spyOn(repo, 'getOpenSessionStartedAt').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ platform: 'twitch' })), {});
    expect(lastChatMessage()).toMatch(/^Not currently live/);
  });
});

describe('stream.followage', () => {
  const step = actionStepRegistry.get('stream.followage')!;

  it('dispatches a twitch.followage OutboundCommand carrying the caller identity', async () => {
    await step.execute(
      makeContext(
        makeEvent({
          platform: 'twitch',
          source: { userId: 'u9', username: 'someviewer', displayName: 'SomeViewer' },
          data: { args: [] },
        }),
      ),
      {},
    );
    const command = lastPublishedCommand();
    expect(command.target).toBe('twitch');
    expect(command.type).toBe('twitch.followage');
    expect(command.payload).toEqual({ userId: 'u9', username: 'someviewer' });
  });

  it('includes a stripped @mention as targetUsername when one was typed', async () => {
    await step.execute(
      makeContext(makeEvent({ platform: 'twitch', data: { args: ['@otherviewer'] } })),
      {},
    );
    expect(lastPublishedCommand().payload.targetUsername).toBe('otherviewer');
  });

  it('replies directly (no dispatch) on a platform other than Twitch', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'tiktok' })), {});
    expect(lastChatMessage()).toBe('Followage is only available on Twitch right now.');
  });
});

describe('stream.accountage', () => {
  const step = actionStepRegistry.get('stream.accountage')!;

  it('dispatches twitch.accountage on Twitch, with an optional target', async () => {
    await step.execute(
      makeContext(makeEvent({ platform: 'twitch', data: { args: ['@otherviewer'] } })),
      {},
    );
    const command = lastPublishedCommand();
    expect(command.target).toBe('twitch');
    expect(command.type).toBe('twitch.accountage');
    expect(command.payload.targetUsername).toBe('otherviewer');
  });

  it('dispatches youtube.accountage on YouTube, ignoring any target arg', async () => {
    await step.execute(
      makeContext(
        makeEvent({
          platform: 'youtube',
          source: { userId: 'channel1', username: 'channel1', displayName: 'Someone' },
          data: { args: ['@otherviewer'] },
        }),
      ),
      {},
    );
    const command = lastPublishedCommand();
    expect(command.target).toBe('youtube');
    expect(command.type).toBe('youtube.accountage');
    expect(command.payload).toEqual({ userId: 'channel1', username: 'channel1' });
  });

  it('replies directly (no dispatch) on a platform with no account-age support', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'tiktok' })), {});
    expect(lastChatMessage()).toBe(
      'Account age is only available on Twitch and YouTube right now.',
    );
  });
});

describe('alerts.toggle', () => {
  const step = actionStepRegistry.get('alerts.toggle')!;

  it('rejects anything other than on/off without touching the variable', async () => {
    const setSpy = vi.spyOn(repo, 'setVariable');
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(setSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !alerts on|off');
  });

  it('turns alerts off', async () => {
    const setSpy = vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent({ data: { args: ['off'] } })), {});
    expect(setSpy).toHaveBeenCalledWith(fakeDb, 'global', 'alerts_enabled', false);
    expect(lastChatMessage()).toBe('Alerts & FX are now disabled.');
  });

  it('turns alerts on, case-insensitively', async () => {
    const setSpy = vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent({ data: { args: ['ON'] } })), {});
    expect(setSpy).toHaveBeenCalledWith(fakeDb, 'global', 'alerts_enabled', true);
    expect(lastChatMessage()).toBe('Alerts & FX are now enabled.');
  });
});

describe('permit.grant', () => {
  const step = actionStepRegistry.get('permit.grant')!;

  it('rejects usage with no target', async () => {
    const setSpy = vi.spyOn(repo, 'setVariable');
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(setSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !permit <user>');
  });

  it("reports when the target hasn't chatted (no loyalty account) yet", async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ data: { args: ['newperson'] } })), {});
    expect(lastChatMessage()).toBe("newperson hasn't chatted yet — can't permit them.");
  });

  it('grants a one-time link permit to the resolved user', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 1,
      platform: 'twitch',
      userId: 'u2',
      username: 'ChattyViewer',
      balance: 5,
      updatedAt: new Date(),
    });
    const setSpy = vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent({ data: { args: ['@chattyviewer'] } })), {});
    expect(setSpy).toHaveBeenCalledWith(fakeDb, 'user', 'link_permit', true, 'u2');
    expect(lastChatMessage()).toBe('ChattyViewer may post one link.');
  });
});

describe('chat.link_guard', () => {
  const step = actionStepRegistry.get('chat.link_guard')!;

  it('ignores a message with no link', async () => {
    const getSpy = vi.spyOn(repo, 'getVariable');
    await step.execute(
      makeContext(makeEvent({ type: 'chat.message', data: { text: 'hello!' } })),
      {},
    );
    expect(getSpy).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('lets a moderator post a link unchecked', async () => {
    const getSpy = vi.spyOn(repo, 'getVariable');
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'check this out https://example.com', userLevel: 'moderator' },
        }),
      ),
      {},
    );
    expect(getSpy).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('consumes a one-time permit instead of blocking', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(true);
    const setSpy = vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'https://example.com', userLevel: 'everyone' },
        }),
      ),
      {},
    );
    expect(setSpy).toHaveBeenCalledWith(fakeDb, 'user', 'link_permit', false, 'u1');
    expect(publish).not.toHaveBeenCalled(); // no delete dispatched, message stays
  });

  it('deletes the message and warns when there is no active permit', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(undefined);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'https://spam.example', userLevel: 'everyone', messageId: 'msg-1' },
        }),
      ),
      {},
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands).toContainEqual({
      target: 'tiktok',
      type: 'mod.delete_message',
      payload: { messageId: 'msg-1' },
    });
    expect(lastChatMessage()).toBe(
      "someviewer, links aren't allowed. A mod can !permit you to post one.",
    );
  });

  it('warns without a delete dispatch when there is no messageId to delete (e.g. no connector support)', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(undefined);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'https://spam.example', userLevel: 'everyone' },
        }),
      ),
      {},
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands.some((c) => c.type === 'mod.delete_message')).toBe(false);
    expect(lastChatMessage()).toBe(
      "someviewer, links aren't allowed. A mod can !permit you to post one.",
    );
  });
});

describe('counter.increment / counter.decrement / counter.reset / counter.get', () => {
  const increment = actionStepRegistry.get('counter.increment')!;
  const decrement = actionStepRegistry.get('counter.decrement')!;
  const reset = actionStepRegistry.get('counter.reset')!;
  const get = actionStepRegistry.get('counter.get')!;

  it('increment adjusts by 1 by default, replies with the new value, and pushes to the overlay', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue({ name: 'Deaths', value: 6 });
    await increment.execute(makeContext(makeEvent({ data: { counterId: 1 } })), { counterId: 1 });
    expect(repo.adjustCounter).toHaveBeenCalledWith(fakeDb, 1, 1);
    expect(lastChatMessage()).toBe('Deaths: 6');
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands).toContainEqual({
      target: 'overlays',
      type: 'overlay.trigger',
      payload: {
        overlay: 'counter',
        type: 'counter.update',
        data: { counterId: 1, name: 'Deaths', value: 6 },
      },
    });
  });

  it('increment honors a custom amount', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue({ name: 'Deaths', value: 10 });
    await increment.execute(makeContext(makeEvent()), { counterId: 1, amount: 5 });
    expect(repo.adjustCounter).toHaveBeenCalledWith(fakeDb, 1, 5);
  });

  it('increment on a counter that no longer exists does nothing (no crash, no reply)', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue(null);
    await increment.execute(makeContext(makeEvent()), { counterId: 999 });
    expect(publish).not.toHaveBeenCalled();
  });

  it('decrement adjusts by a negative amount', async () => {
    vi.spyOn(repo, 'adjustCounter').mockResolvedValue({ name: 'Lives', value: 2 });
    await decrement.execute(makeContext(makeEvent()), { counterId: 3, amount: 1 });
    expect(repo.adjustCounter).toHaveBeenCalledWith(fakeDb, 3, -1);
    expect(lastChatMessage()).toBe('Lives: 2');
  });

  it('reset zeroes the counter and replies accordingly', async () => {
    vi.spyOn(repo, 'resetCounter').mockResolvedValue({ name: 'Deaths', value: 0 });
    await reset.execute(makeContext(makeEvent()), { counterId: 1 });
    expect(lastChatMessage()).toBe('Deaths reset to 0.');
  });

  it('get replies with the current value without adjusting it', async () => {
    vi.spyOn(repo, 'getCounter').mockResolvedValue({
      id: 1,
      name: 'Deaths',
      resetOnGameChange: false,
      createdAt: new Date(),
    });
    vi.spyOn(repo, 'getCounterValue').mockResolvedValue(4);
    const adjustSpy = vi.spyOn(repo, 'adjustCounter');
    await get.execute(makeContext(makeEvent()), { counterId: 1 });
    expect(adjustSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Deaths: 4');
  });
});

describe('command.manage', () => {
  const step = actionStepRegistry.get('command.manage')!;
  // command.manage bypasses repo.ts and operates on actions/triggers/actionSteps directly (same
  // tables http.ts's /actions* routes use) — fakeDb needs real insert/update/delete chains for
  // this one step, unlike every other suite here which only ever mocks repo.* functions.
  const mutableDb = fakeDb as unknown as {
    insert: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };

  function fakeInsert(returningRows: unknown[] = []) {
    return vi.fn(() => ({
      values: vi.fn(() => ({ returning: vi.fn(async () => returningRows) })),
    }));
  }

  function fakeUpdate() {
    const setSpy = vi.fn(() => ({ where: vi.fn(async () => undefined) }));
    return { update: vi.fn(() => ({ set: setSpy })), setSpy };
  }

  function fakeDelete() {
    const whereSpy = vi.fn(async () => undefined);
    return { del: vi.fn(() => ({ where: whereSpy })), whereSpy };
  }

  function commandRow(id: number, name: string, level: 'everyone' | 'moderator' = 'everyone') {
    const children: unknown[] = [
      { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
      { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: name } },
    ];
    if (level !== 'everyone') {
      children.push({ kind: 'clause', clause: { kind: 'userLevel', min: level } });
    }
    return {
      id,
      name: `!${name}`,
      enabled: true,
      description: null,
      trigger: {
        id: id + 1000,
        conditionTree: { kind: 'and', children },
        cooldownMs: 0,
        cooldownScope: 'global',
      },
    };
  }

  it('add rejects usage with no reply text', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([]);
    mutableDb.insert = fakeInsert();
    await step.execute(makeContext(makeEvent({ data: { args: ['add', 'hype'] } })), {});
    expect(mutableDb.insert).not.toHaveBeenCalled();
    expect(lastChatMessage()).toMatch(/^Usage: !command/);
  });

  it('add creates the action/trigger/step and confirms', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([]);
    mutableDb.insert = fakeInsert([{ id: 42 }]);
    await step.execute(
      makeContext(makeEvent({ data: { args: ['add', 'hype', 'LETS', 'GO'] } })),
      {},
    );
    expect(mutableDb.insert).toHaveBeenCalledTimes(3); // action, trigger, step
    expect(lastChatMessage()).toBe('Added !hype.');
  });

  it('add refuses to create a duplicate', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    mutableDb.insert = fakeInsert();
    await step.execute(
      makeContext(makeEvent({ data: { args: ['add', 'hype', 'LETS', 'GO'] } })),
      {},
    );
    expect(mutableDb.insert).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('!hype already exists.');
  });

  it('edit updates a simple chat.send command', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    vi.spyOn(repo, 'loadActionSteps').mockResolvedValue([
      { id: 7, actionId: 1, position: 0, stepType: 'chat.send', params: { message: 'old' } },
    ] as never);
    const { update, setSpy } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(
      makeContext(makeEvent({ data: { args: ['edit', 'hype', 'NEW', 'TEXT'] } })),
      {},
    );
    expect(setSpy).toHaveBeenCalledWith({ params: { message: 'NEW TEXT' } });
    expect(lastChatMessage()).toBe('Updated !hype.');
  });

  it('edit refuses a command that is not a simple chat.send step', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'redeem') as never,
    ]);
    vi.spyOn(repo, 'loadActionSteps').mockResolvedValue([
      { id: 7, actionId: 1, position: 0, stepType: 'redeem.command', params: {} },
    ] as never);
    const { update } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(makeContext(makeEvent({ data: { args: ['edit', 'redeem', 'x'] } })), {});
    expect(update).not.toHaveBeenCalled();
    expect(lastChatMessage()).toMatch(/isn't a simple text-reply command/);
  });

  it('edit reports when the command does not exist', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent({ data: { args: ['edit', 'nope', 'x'] } })), {});
    expect(lastChatMessage()).toBe('No command named !nope.');
  });

  it('remove deletes a simple chat.send command', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    vi.spyOn(repo, 'loadActionSteps').mockResolvedValue([
      { id: 7, actionId: 1, position: 0, stepType: 'chat.send', params: {} },
    ] as never);
    const { del, whereSpy } = fakeDelete();
    mutableDb.delete = del;
    await step.execute(makeContext(makeEvent({ data: { args: ['remove', 'hype'] } })), {});
    expect(whereSpy).toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Removed !hype.');
  });

  it('cooldown updates the trigger cooldownMs', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    const { update, setSpy } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(makeContext(makeEvent({ data: { args: ['cooldown', 'hype', '10'] } })), {});
    expect(setSpy).toHaveBeenCalledWith({ cooldownMs: 10000 });
    expect(lastChatMessage()).toBe('!hype cooldown set to 10s.');
  });

  it('permission adds a userLevel clause to the existing tree', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    const { update, setSpy } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(
      makeContext(makeEvent({ data: { args: ['permission', 'hype', 'moderator'] } })),
      {},
    );
    expect(setSpy).toHaveBeenCalledWith({
      conditionTree: {
        kind: 'and',
        children: [
          { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
          { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: 'hype' } },
          { kind: 'clause', clause: { kind: 'userLevel', min: 'moderator' } },
        ],
      },
    });
    expect(lastChatMessage()).toBe('!hype permission set to moderator.');
  });

  it('permission back to everyone removes the userLevel clause', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype', 'moderator') as never,
    ]);
    const { update, setSpy } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(
      makeContext(makeEvent({ data: { args: ['permission', 'hype', 'everyone'] } })),
      {},
    );
    expect(setSpy).toHaveBeenCalledWith({
      conditionTree: {
        kind: 'and',
        children: [
          { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
          { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: 'hype' } },
        ],
      },
    });
  });

  it('permission rejects an invalid level', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    const { update } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(
      makeContext(makeEvent({ data: { args: ['permission', 'hype', 'nonsense'] } })),
      {},
    );
    expect(update).not.toHaveBeenCalled();
    expect(lastChatMessage()).toMatch(/^Usage: !command/);
  });

  it('enable and disable toggle the action', async () => {
    vi.spyOn(repo, 'loadAllEventActionsWithTriggers').mockResolvedValue([
      commandRow(1, 'hype') as never,
    ]);
    const { update, setSpy } = fakeUpdate();
    mutableDb.update = update;
    await step.execute(makeContext(makeEvent({ data: { args: ['disable', 'hype'] } })), {});
    expect(setSpy).toHaveBeenCalledWith({ enabled: false });
    expect(lastChatMessage()).toBe('!hype disabled.');
  });

  it('replies with usage for an unrecognized subcommand', async () => {
    await step.execute(makeContext(makeEvent({ data: { args: ['frobnicate'] } })), {});
    expect(lastChatMessage()).toMatch(/^Usage: !command/);
  });
});

describe('discord.reply', () => {
  const step = actionStepRegistry.get('discord.reply')!;

  it("publishes a discord.send command with the triggering event's channelId", async () => {
    const result = await step.execute(
      makeContext(makeEvent({ platform: 'discord', data: { command: 'hi', channelId: '555' } })),
      { message: 'hey there' },
    );
    expect(result.ok).toBe(true);
    const command = lastPublishedCommand();
    expect(command).toEqual({
      target: 'integrations',
      type: 'discord.send',
      payload: { message: 'hey there', channelId: '555' },
    });
  });

  it('errors when the triggering Discord event has no channelId', async () => {
    const result = await step.execute(
      makeContext(makeEvent({ platform: 'discord', data: { command: 'hi' } })),
      { message: 'hey there' },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no channelId/);
  });

  it('no-ops (does not publish) when the triggering event is not from Discord', async () => {
    const result = await step.execute(makeContext(makeEvent({ platform: 'twitch', data: {} })), {
      message: 'hey there',
    });
    expect(result.ok).toBe(true);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('game.duel / game.duel_accept / game.duel_decline', () => {
  const duel = actionStepRegistry.get('game.duel')!;
  const accept = actionStepRegistry.get('game.duel_accept')!;
  const decline = actionStepRegistry.get('game.duel_decline')!;

  it('rejects malformed usage', async () => {
    await duel.execute(makeContext(makeEvent({ data: { args: ['@friend'] } })), {});
    expect(lastChatMessage()).toBe('Usage: !duel <user> <amount>');
  });

  it('refuses to let someone duel themselves', async () => {
    await duel.execute(makeContext(makeEvent({ data: { args: ['someviewer', '10'] } })), {});
    expect(lastChatMessage()).toBe("You can't duel yourself.");
  });

  it("rejects a challenge the challenger can't cover", async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(5);
    await duel.execute(makeContext(makeEvent({ data: { args: ['target', '50'] } })), {});
    expect(lastChatMessage()).toBe('You only have 5 points.');
  });

  it("reports when the target hasn't chatted yet", async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await duel.execute(makeContext(makeEvent({ data: { args: ['ghost', '50'] } })), {});
    expect(lastChatMessage()).toBe("ghost hasn't chatted yet — can't duel them.");
  });

  it('issues a challenge and lets the target accept it, transferring the wager to the winner', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'tiktok',
      userId: 'target-id',
      username: 'target',
      balance: 100,
      updatedAt: new Date(),
    });

    await duel.execute(
      makeContext(
        makeEvent({
          source: { userId: 'u1', username: 'challenger', displayName: 'Challenger' },
          data: { args: ['target', '50'] },
        }),
      ),
      {},
    );
    expect(lastChatMessage()).toMatch(/^⚔️ challenger challenges target to a duel for 50 points!/);

    const transferSpy = vi
      .spyOn(repo, 'transferLoyaltyPoints')
      .mockResolvedValue({ fromBalance: 50, toBalance: 150 });
    vi.spyOn(Math, 'random').mockReturnValue(0.1); // challenger wins

    // Target (userId: target-id) resolves the challenge with !accept.
    await accept.execute(
      makeContext(
        makeEvent({ source: { userId: 'target-id', username: 'target', displayName: 'Target' } }),
      ),
      {},
    );
    expect(transferSpy).toHaveBeenCalledWith(
      fakeDb,
      'tiktok',
      { userId: 'target-id', username: 'target' },
      { userId: 'u1', username: 'challenger' },
      50,
    );
    expect(lastChatMessage()).toMatch(
      /^⚔️ challenger wins the duel and takes 50 points from target!$/,
    );
  });

  it('lets the target decline without transferring anything', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'tiktok',
      userId: 'target-id',
      username: 'target',
      balance: 100,
      updatedAt: new Date(),
    });
    await duel.execute(
      makeContext(
        makeEvent({
          source: { userId: 'u1', username: 'challenger', displayName: 'Challenger' },
          data: { args: ['target', '50'] },
        }),
      ),
      {},
    );

    const transferSpy = vi.spyOn(repo, 'transferLoyaltyPoints');
    await decline.execute(
      makeContext(
        makeEvent({ source: { userId: 'target-id', username: 'target', displayName: 'Target' } }),
      ),
      {},
    );
    expect(transferSpy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('target declined the duel.');
  });

  it("reports when there's no pending challenge to accept/decline", async () => {
    await accept.execute(
      makeContext(
        makeEvent({ source: { userId: 'nobody', username: 'nobody', displayName: 'Nobody' } }),
      ),
      {},
    );
    expect(lastChatMessage()).toBe("You don't have a pending duel challenge.");
  });

  it('refuses a second challenge against a target that already has one pending', async () => {
    vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(100);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'tiktok',
      userId: 'target-id',
      username: 'target',
      balance: 100,
      updatedAt: new Date(),
    });
    await duel.execute(
      makeContext(
        makeEvent({
          source: { userId: 'u1', username: 'challenger', displayName: 'Challenger' },
          data: { args: ['target', '50'] },
        }),
      ),
      {},
    );
    await duel.execute(
      makeContext(
        makeEvent({
          source: { userId: 'u3', username: 'someone-else', displayName: 'Someone Else' },
          data: { args: ['target', '75'] },
        }),
      ),
      {},
    );
    expect(lastChatMessage()).toBe('target already has a pending duel — try again in a bit.');
  });
});

describe('game.votekick', () => {
  const step = actionStepRegistry.get('game.votekick')!;

  it('rejects malformed usage', async () => {
    await step.execute(makeContext(makeEvent({ data: { args: [] } })), {});
    expect(lastChatMessage()).toBe('Usage: !votekick <user>');
  });

  it('refuses to let someone votekick themselves', async () => {
    await step.execute(makeContext(makeEvent({ data: { args: ['someviewer'] } })), {});
    expect(lastChatMessage()).toBe("You can't votekick yourself.");
  });

  it('refuses a votekick against the connected streamer', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue('thestreamer');
    await step.execute(makeContext(makeEvent({ data: { args: ['thestreamer'] } })), {});
    expect(lastChatMessage()).toBe("Can't votekick the streamer.");
  });

  it("reports when the target hasn't chatted yet", async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({ data: { args: ['ghost'] } })), {});
    expect(lastChatMessage()).toBe("ghost hasn't chatted yet — can't votekick them.");
  });

  it('reports the running vote count while under threshold', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'tiktok',
      userId: 'target-id',
      username: 'target',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'getVotekickSettings').mockResolvedValue({
      threshold: 3,
      windowSeconds: 60,
      timeoutSeconds: 600,
    });
    await step.execute(
      makeContext(
        makeEvent({
          source: { userId: 'v1', username: 'voter1', displayName: 'V1' },
          data: { args: ['target'] },
        }),
      ),
      {},
    );
    expect(lastChatMessage()).toBe('Votekick against target: 1/3 votes.');
  });

  it('dispatches mod.timeout once the threshold is reached', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'tiktok',
      userId: 'target-id',
      username: 'target',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'getVotekickSettings').mockResolvedValue({
      threshold: 1,
      windowSeconds: 60,
      timeoutSeconds: 600,
    });
    await step.execute(
      makeContext(
        makeEvent({
          source: { userId: 'v1', username: 'voter1', displayName: 'V1' },
          data: { args: ['target'] },
        }),
      ),
      {},
    );
    // mod.timeout is dispatched before the chat.send reply — check the second-to-last publish
    // call, not the last (lastPublishedCommand()/lastChatMessage() both only see the final one).
    const timeoutCall = publish.mock.calls.at(-2);
    expect(timeoutCall).toBeDefined();
    const command = JSON.parse(timeoutCall![1] as string);
    expect(command).toMatchObject({
      type: 'mod.timeout',
      payload: { userId: 'target-id', durationSeconds: 600, reason: 'votekick' },
    });
    expect(lastChatMessage()).toBe('🗳️ Votekick against target passed! Timed out.');
  });

  it('does not double-count a repeat vote from the same voter', async () => {
    vi.spyOn(repo, 'getStreamerUsername').mockResolvedValue(null);
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'tiktok',
      userId: 'target-id',
      username: 'target',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'getVotekickSettings').mockResolvedValue({
      threshold: 5,
      windowSeconds: 60,
      timeoutSeconds: 600,
    });
    const event = makeEvent({
      source: { userId: 'v1', username: 'voter1', displayName: 'V1' },
      data: { args: ['target'] },
    });
    await step.execute(makeContext(event), {});
    await step.execute(makeContext(event), {});
    expect(lastChatMessage()).toBe('Votekick against target: 1/5 votes.');
  });
});

describe('game.bingo_new / game.bingo_mark', () => {
  const bingoNew = actionStepRegistry.get('game.bingo_new')!;
  const bingoMark = actionStepRegistry.get('game.bingo_mark')!;

  it('game.bingo_new refuses a non-mod', async () => {
    await bingoNew.execute(makeContext(makeEvent({ data: {} })), {});
    expect(lastChatMessage()).toBe('Only mods can start a new bingo board.');
  });

  it('game.bingo_new reports when the phrase pool is too small', async () => {
    vi.spyOn(repo, 'drawBingoBoard').mockResolvedValue(null);
    await bingoNew.execute(makeContext(makeEvent({ data: { userLevel: 'moderator' } })), {});
    expect(lastChatMessage()).toBe(
      'Not enough bingo phrases configured — add some on the dashboard first.',
    );
  });

  it('game.bingo_new draws a fresh board', async () => {
    vi.spyOn(repo, 'drawBingoBoard').mockResolvedValue([{ text: 'a', marked: false }]);
    await bingoNew.execute(makeContext(makeEvent({ data: { userLevel: 'broadcaster' } })), {});
    expect(lastChatMessage()).toBe('🎉 New bingo board! Use !bingo <n> to mark a square.');
  });

  it('game.bingo_mark refuses a non-mod', async () => {
    await bingoMark.execute(makeContext(makeEvent({ data: { args: ['1'] } })), {});
    expect(lastChatMessage()).toBe('Only mods can mark the bingo board.');
  });

  it('game.bingo_mark rejects an out-of-range square', async () => {
    await bingoMark.execute(
      makeContext(makeEvent({ data: { userLevel: 'moderator', args: ['99'] } })),
      {},
    );
    expect(lastChatMessage()).toBe('Usage: !bingo <1-25>');
  });

  it('game.bingo_mark refuses to mark the free center square', async () => {
    await bingoMark.execute(
      makeContext(makeEvent({ data: { userLevel: 'moderator', args: ['13'] } })),
      {},
    );
    expect(lastChatMessage()).toBe('That square is already free.');
  });

  it('game.bingo_mark reports when there is no active board', async () => {
    vi.spyOn(repo, 'markBingoSquare').mockResolvedValue(null);
    await bingoMark.execute(
      makeContext(makeEvent({ data: { userLevel: 'moderator', args: ['1'] } })),
      {},
    );
    expect(lastChatMessage()).toBe('No active bingo board — start one with !bingonew.');
  });

  it('game.bingo_mark marks a square without announcing a win when no line is complete', async () => {
    const squares = Array.from({ length: 25 }, (_, i) =>
      i === 12 ? null : { text: `phrase-${i}`, marked: false },
    );
    squares[0] = { text: 'phrase-0', marked: true };
    vi.spyOn(repo, 'markBingoSquare').mockResolvedValue(squares as never);
    await bingoMark.execute(
      makeContext(makeEvent({ data: { userLevel: 'moderator', args: ['1'] } })),
      {},
    );
    expect(lastChatMessage()).toBe('Marked square 1.');
  });

  it('game.bingo_mark announces a win and fires overlay.trigger when a row completes', async () => {
    // Row 0 (indices 0-4) all marked/free — a completed line.
    const squares = Array.from({ length: 25 }, (_, i) =>
      i === 12 ? null : { text: `phrase-${i}`, marked: i < 5 },
    );
    vi.spyOn(repo, 'markBingoSquare').mockResolvedValue(squares as never);
    await bingoMark.execute(
      makeContext(makeEvent({ data: { userLevel: 'moderator', args: ['5'] } })),
      {},
    );
    // The chat reply happens before the overlay.trigger dispatch, so it's the second-to-last
    // publish call, not the last (lastChatMessage() only sees the final one).
    const chatCall = publish.mock.calls.at(-2);
    expect(chatCall).toBeDefined();
    const chatCommand = JSON.parse(chatCall![1] as string);
    expect(chatCommand.payload.message).toBe('🎉 BINGO! We have a winner!');

    const overlayCommand = lastPublishedCommand();
    expect(overlayCommand).toMatchObject({
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: 'bingo', type: 'bingo.win' },
    });
  });
});

describe('automod.check', () => {
  const step = actionStepRegistry.get('automod.check')!;

  function ruleRow(overrides: Partial<import('../repo/automod.js').AutomodRule> = {}) {
    return {
      id: 1,
      name: 'no-spam-links',
      ruleType: 'word' as const,
      pattern: 'badword',
      threshold: null,
      minLength: null,
      action: 'warn' as const,
      timeoutSeconds: 600,
      exemptAtLevel: 'moderator' as const,
      enabled: true,
      ...overrides,
    };
  }

  it('does nothing when no rules are configured', async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([]);
    await step.execute(
      makeContext(makeEvent({ type: 'chat.message', data: { text: 'badword here' } })),
      {},
    );
    expect(publish).not.toHaveBeenCalled();
  });

  it('never applies rules to the broadcaster, regardless of a rule exemption level', async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([
      ruleRow({ exemptAtLevel: 'everyone' }),
    ]);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'badword', userLevel: 'broadcaster' },
        }),
      ),
      {},
    );
    expect(publish).not.toHaveBeenCalled();
  });

  it('warns in chat on a warn-action word rule, without dispatching mod commands', async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([ruleRow({ action: 'warn' })]);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'contains badword', userLevel: 'everyone', messageId: 'm1' },
        }),
      ),
      {},
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands.some((c) => c.type === 'mod.delete_message')).toBe(false);
    expect(commands.some((c) => c.type === 'mod.timeout')).toBe(false);
    expect(lastChatMessage()).toBe('someviewer, that message violated the "no-spam-links" rule.');
  });

  it('deletes the message on a delete-action rule once the warning threshold is reached', async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([ruleRow({ action: 'delete' })]);
    vi.spyOn(repo, 'getAutomodWarningSettings').mockResolvedValue({ warningsAllowed: 3 });
    vi.spyOn(repo, 'recordAutomodWarning').mockResolvedValue(3);
    vi.spyOn(repo, 'clearAutomodWarnings').mockResolvedValue(undefined);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'badword', userLevel: 'everyone', messageId: 'm2' },
        }),
      ),
      {},
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands).toContainEqual({
      target: 'tiktok',
      type: 'mod.delete_message',
      payload: { messageId: 'm2' },
    });
    expect(repo.clearAutomodWarnings).toHaveBeenCalled();
  });

  it('warns instead of deleting when a delete-action rule trips below the warning threshold', async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([ruleRow({ action: 'delete' })]);
    vi.spyOn(repo, 'getAutomodWarningSettings').mockResolvedValue({ warningsAllowed: 3 });
    vi.spyOn(repo, 'recordAutomodWarning').mockResolvedValue(1);
    const clearSpy = vi.spyOn(repo, 'clearAutomodWarnings').mockResolvedValue(undefined);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'badword', userLevel: 'everyone', messageId: 'm2b' },
        }),
      ),
      {},
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands.some((c) => c.type === 'mod.delete_message')).toBe(false);
    expect(lastChatMessage()).toBe(
      'someviewer, warning 1/3: that message violated the "no-spam-links" rule.',
    );
    expect(clearSpy).not.toHaveBeenCalled();
  });

  it('deletes and times out on a timeout-action rule once the warning threshold is reached', async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([
      ruleRow({ action: 'timeout', timeoutSeconds: 120 }),
    ]);
    vi.spyOn(repo, 'getAutomodWarningSettings').mockResolvedValue({ warningsAllowed: 3 });
    vi.spyOn(repo, 'recordAutomodWarning').mockResolvedValue(3);
    vi.spyOn(repo, 'clearAutomodWarnings').mockResolvedValue(undefined);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'badword', userLevel: 'everyone', messageId: 'm3' },
        }),
      ),
      {},
    );
    const commands = publish.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(commands).toContainEqual({
      target: 'tiktok',
      type: 'mod.delete_message',
      payload: { messageId: 'm3' },
    });
    expect(commands).toContainEqual({
      target: 'tiktok',
      type: 'mod.timeout',
      payload: { userId: 'u1', durationSeconds: 120, reason: 'automod: no-spam-links' },
    });
  });

  it("exempts a user at or above the rule's configured exemption level", async () => {
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([
      ruleRow({ exemptAtLevel: 'subscriber' }),
    ]);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.message',
          data: { text: 'badword', userLevel: 'subscriber' },
        }),
      ),
      {},
    );
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('automod.manage', () => {
  const step = actionStepRegistry.get('automod.manage')!;

  it('!automod add creates a word rule', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue(null);
    const createSpy = vi.spyOn(repo, 'createAutomodRule').mockResolvedValue({} as never);
    await step.execute(
      makeContext(
        makeEvent({ type: 'chat.command', data: { args: ['add', 'no-slurs', 'word', 'badword'] } }),
      ),
      {},
    );
    expect(createSpy).toHaveBeenCalledWith(fakeDb, {
      name: 'no-slurs',
      ruleType: 'word',
      pattern: 'badword',
      action: 'warn',
    });
    expect(lastChatMessage()).toBe('Added automod rule "no-slurs".');
  });

  it('!automod add refuses a duplicate name', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue({ id: 1 } as never);
    await step.execute(
      makeContext(
        makeEvent({ type: 'chat.command', data: { args: ['add', 'no-slurs', 'word', 'badword'] } }),
      ),
      {},
    );
    expect(lastChatMessage()).toBe('A rule named "no-slurs" already exists.');
  });

  it('!automod add rejects an out-of-range symbol_spam threshold', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue(null);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.command',
          data: { args: ['add', 'spam-check', 'symbol_spam', '1.5'] },
        }),
      ),
      {},
    );
    expect(lastChatMessage()).toBe('Threshold for symbol_spam must be a number between 0 and 1.');
  });

  it('!automod add accepts a plain positive threshold for longmessage (not fraction-limited)', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue(null);
    const createSpy = vi.spyOn(repo, 'createAutomodRule').mockResolvedValue({} as never);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.command',
          data: { args: ['add', 'long-msgs', 'longmessage', '300'] },
        }),
      ),
      {},
    );
    expect(createSpy).toHaveBeenCalledWith(fakeDb, {
      name: 'long-msgs',
      ruleType: 'longmessage',
      threshold: 300,
      action: 'warn',
    });
    expect(lastChatMessage()).toBe('Added automod rule "long-msgs".');
  });

  it('!automod add parses a "minLength,threshold" pair for caps_spam', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue(null);
    const createSpy = vi.spyOn(repo, 'createAutomodRule').mockResolvedValue({} as never);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.command',
          data: { args: ['add', 'no-caps', 'caps_spam', '15,0.5', 'timeout'] },
        }),
      ),
      {},
    );
    expect(createSpy).toHaveBeenCalledWith(fakeDb, {
      name: 'no-caps',
      ruleType: 'caps_spam',
      minLength: 15,
      threshold: 0.5,
      action: 'timeout',
    });
    expect(lastChatMessage()).toBe('Added automod rule "no-caps".');
  });

  it('!automod add rejects a malformed "minLength,threshold" pair for repeated_chars', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue(null);
    await step.execute(
      makeContext(
        makeEvent({
          type: 'chat.command',
          data: { args: ['add', 'no-spam', 'repeated_chars', 'notanumber'] },
        }),
      ),
      {},
    );
    expect(lastChatMessage()).toBe(
      'Value for repeated_chars must be "<minLength>,<threshold>", for example 15,10.',
    );
  });

  it('!automod remove deletes an existing rule by name', async () => {
    vi.spyOn(repo, 'getAutomodRuleByName').mockResolvedValue({ id: 7 } as never);
    const deleteSpy = vi.spyOn(repo, 'deleteAutomodRule').mockResolvedValue(true);
    await step.execute(
      makeContext(makeEvent({ type: 'chat.command', data: { args: ['remove', 'no-slurs'] } })),
      {},
    );
    expect(deleteSpy).toHaveBeenCalledWith(fakeDb, 7);
    expect(lastChatMessage()).toBe('Removed automod rule "no-slurs".');
  });

  it('!automod list summarizes every rule', async () => {
    vi.spyOn(repo, 'listAutomodRules').mockResolvedValue([
      {
        id: 1,
        name: 'no-slurs',
        ruleType: 'word',
        action: 'warn',
        enabled: true,
      } as never,
      {
        id: 2,
        name: 'spam-check',
        ruleType: 'symbol_spam',
        action: 'delete',
        enabled: false,
      } as never,
    ]);
    await step.execute(
      makeContext(makeEvent({ type: 'chat.command', data: { args: ['list'] } })),
      {},
    );
    expect(lastChatMessage()).toBe(
      'Automod rules: no-slurs(word/warn) spam-check(symbol_spam/delete,off)',
    );
  });

  it('replies with usage on an unrecognized subcommand', async () => {
    await step.execute(
      makeContext(makeEvent({ type: 'chat.command', data: { args: ['bogus'] } })),
      {},
    );
    expect(lastChatMessage()).toMatch(/^Usage: !automod/);
  });
});
