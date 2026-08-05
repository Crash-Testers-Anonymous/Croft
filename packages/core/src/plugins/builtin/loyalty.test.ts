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

function makeEvent(args: string[] = []): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: { args },
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function lastChatMessage(): string | undefined {
  const lastCall = publish.mock.calls.at(-1);
  if (!lastCall) return undefined;
  return (JSON.parse(lastCall[1] as string) as { payload: { message: string } }).payload.message;
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
  vi.spyOn(repo, 'getCurrencyLabel').mockResolvedValue('points');
});

describe('points.add', () => {
  const step = actionStepRegistry.get('points.add')!;

  it('adjusts the caller balance up by amount', async () => {
    vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(150);
    const result = await step.execute(makeContext(makeEvent()), { amount: 50 });
    expect(repo.adjustLoyaltyBalance).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'someviewer',
      50,
    );
    expect(result).toEqual({ ok: true, output: { balance: 150 } });
  });
});

describe('points.subtract', () => {
  const step = actionStepRegistry.get('points.subtract')!;

  it('adjusts the caller balance down by amount', async () => {
    vi.spyOn(repo, 'adjustLoyaltyBalance').mockResolvedValue(50);
    await step.execute(makeContext(makeEvent()), { amount: 50 });
    expect(repo.adjustLoyaltyBalance).toHaveBeenCalledWith(
      fakeDb,
      'twitch',
      'u1',
      'someviewer',
      -50,
    );
  });
});

describe('points.redeem', () => {
  const step = actionStepRegistry.get('points.redeem')!;

  it('reports the linked action id for a fulfilled action_trigger item', async () => {
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({
      ok: true,
      item: {
        id: 1,
        name: 'Song Skip',
        cost: 100,
        description: null,
        enabled: true,
        fulfillmentType: 'action_trigger',
        linkedActionId: 42,
      },
    });
    const result = await step.execute(makeContext(makeEvent()), { itemId: 1 });
    expect(result).toEqual({ ok: true, output: { linkedActionId: 42 } });
  });

  it('returns ok with no output for a manual-fulfillment redemption', async () => {
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({
      ok: true,
      item: {
        id: 2,
        name: 'Shoutout',
        cost: 50,
        description: null,
        enabled: true,
        fulfillmentType: 'manual',
        linkedActionId: null,
      },
    });
    const result = await step.execute(makeContext(makeEvent()), { itemId: 2 });
    expect(result).toEqual({ ok: true });
  });

  it('propagates a redemption error', async () => {
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({ ok: false, error: 'Not enough points.' });
    const result = await step.execute(makeContext(makeEvent()), { itemId: 3 });
    expect(result).toEqual({ ok: false, error: 'Not enough points.' });
  });
});

describe('redeem.command', () => {
  const step = actionStepRegistry.get('redeem.command')!;

  it('lists redeemable items when called with no arguments', async () => {
    vi.spyOn(repo, 'listStoreItems').mockResolvedValue([
      {
        id: 1,
        name: 'Song Skip',
        cost: 100,
        description: null,
        enabled: true,
        fulfillmentType: 'manual',
        linkedActionId: null,
      },
    ]);
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('Redeemable: Song Skip (100)');
  });

  it('reports when there are no redeemable items', async () => {
    vi.spyOn(repo, 'listStoreItems').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent([])), {});
    expect(lastChatMessage()).toBe('No redeemable items right now.');
  });

  it('reports when the named item does not exist', async () => {
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['Nonexistent', 'Item'])), {});
    expect(lastChatMessage()).toBe(
      'No item named "Nonexistent Item". Type !redeem to see what\'s available.',
    );
  });

  it('redeems a found item by name and announces success', async () => {
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue({
      id: 1,
      name: 'Song Skip',
      cost: 100,
      description: null,
      enabled: true,
      fulfillmentType: 'manual',
      linkedActionId: null,
    });
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({ ok: true });
    await step.execute(makeContext(makeEvent(['Song', 'Skip'])), {});
    expect(lastChatMessage()).toBe('someviewer redeemed Song Skip!');
  });

  it('reports a redemption failure via chat', async () => {
    vi.spyOn(repo, 'findStoreItemByName').mockResolvedValue({
      id: 1,
      name: 'Song Skip',
      cost: 100,
      description: null,
      enabled: true,
      fulfillmentType: 'manual',
      linkedActionId: null,
    });
    vi.spyOn(repo, 'redeemStoreItem').mockResolvedValue({ ok: false, error: 'Not enough points.' });
    await step.execute(makeContext(makeEvent(['Song', 'Skip'])), {});
    expect(lastChatMessage()).toBe('Not enough points.');
  });
});

describe('points.balance', () => {
  const step = actionStepRegistry.get('points.balance')!;

  it('reports the caller display name and balance', async () => {
    vi.spyOn(repo, 'getLoyaltyBalance').mockResolvedValue(250);
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('SomeViewer: 250 points');
    expect(result).toEqual({ ok: true, output: { balance: 250 } });
  });
});

describe('points.give', () => {
  const step = actionStepRegistry.get('points.give')!;

  it('transfers points to a known recipient', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'twitch',
      userId: 'u2',
      username: 'otherviewer',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'transferLoyaltyPoints').mockResolvedValue({ fromBalance: 50, toBalance: 100 });
    const result = await step.execute(makeContext(makeEvent(['otherviewer', '50'])), {});
    expect(lastChatMessage()).toBe('Gave 50 points to otherviewer.');
    expect(result).toEqual({ ok: true, output: { fromBalance: 50, toBalance: 100 } });
  });

  it('replies with usage on a missing or non-numeric amount', async () => {
    await step.execute(makeContext(makeEvent(['otherviewer', 'abc'])), {});
    expect(lastChatMessage()).toBe('Usage: !give <user> <amount>');
  });

  it('refuses to let a viewer give points to themselves', async () => {
    await step.execute(makeContext(makeEvent(['SomeViewer', '10'])), {});
    expect(lastChatMessage()).toBe("You can't give points to yourself.");
  });

  it('reports when the recipient has never earned any points', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['otherviewer', '10'])), {});
    expect(lastChatMessage()).toBe("otherviewer hasn't earned any points yet.");
  });

  it('reports insufficient balance when the transfer is rejected', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 2,
      platform: 'twitch',
      userId: 'u2',
      username: 'otherviewer',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'transferLoyaltyPoints').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent(['otherviewer', '10'])), {});
    expect(lastChatMessage()).toBe("You don't have 10 points to give.");
  });
});

describe('points.leaderboard', () => {
  const step = actionStepRegistry.get('points.leaderboard')!;

  it('renders a ranked leaderboard', async () => {
    vi.spyOn(repo, 'getLeaderboard').mockResolvedValue([
      {
        id: 1,
        platform: 'twitch',
        userId: 'u1',
        username: 'top',
        balance: 500,
        updatedAt: new Date(),
      },
      {
        id: 2,
        platform: 'twitch',
        userId: 'u2',
        username: 'second',
        balance: 300,
        updatedAt: new Date(),
      },
    ]);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('Top points: 1. top (500), 2. second (300)');
  });

  it('reports when there is nothing on the leaderboard yet', async () => {
    vi.spyOn(repo, 'getLeaderboard').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('No points tracked yet.');
  });

  it('clamps limit to the 1-10 range', async () => {
    vi.spyOn(repo, 'getLeaderboard').mockResolvedValue([]);
    await step.execute(makeContext(makeEvent()), { limit: 999 });
    expect(repo.getLeaderboard).toHaveBeenCalledWith(fakeDb, 10);
  });
});
