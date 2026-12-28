/**
 * Points games against a real Postgres: what gets charged, paid and refunded, the deadlines, the
 * per-viewer limits and the one-round-at-a-time guarantees.
 */
import {
  actionSteps,
  actions,
  automodRules,
  events,
  gamePlayers,
  gameRounds,
  loyaltyLedger,
  loyaltyPoints,
  prizeWheels,
  raffleEntries,
  raffles,
  triggers,
} from '@streamtool/db';
import type { GameId, GameSettings, StreamEvent, UserLevel } from '@streamtool/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { attackBoss, settleBoss, startBoss } from '../src/games/boss.js';
import type { GameDeps } from '../src/games/common.js';
import { cancelGame, saveSettings } from '../src/games/control.js';
import { castLine } from '../src/games/fishing.js';
import { settleGuess, startGuessGame, submitGuess } from '../src/games/guess.js';
import { joinHeist, settleHeist } from '../src/games/heist.js';
import { flushPlays, MAX_WAITING_PLAYS } from '../src/games/plays.js';
import { playSlots } from '../src/games/slots.js';
import { pruneGameData, ROUND_HISTORY_MS } from '../src/games/tick.js';
import { promoteSpin, runPendingPrizes, settleWheel, spinWheel } from '../src/games/wheel.js';
import { invalidateAutomodRulesCache } from '../src/repo/automod.js';

let testDb: TestDatabase;
let now = new Date('2026-05-01T12:00:00Z');
let dice = 0;
let sent = 0;
let published: { target: string; type: string; payload: Record<string, unknown> }[] = [];
let deps: GameDeps;

const later = (seconds: number) => {
  now = new Date(now.getTime() + seconds * 1000);
};

function chat(user: string, args: string[] = [], userLevel: UserLevel = 'everyone'): StreamEvent {
  return {
    // Each call is a new message; hand the same object in twice to replay one.
    id: `e-${++sent}`,
    timestamp: now.toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: `id-${user}`, username: user, displayName: user },
    data: { args, userLevel },
  };
}

const dashboard: StreamEvent = {
  get id() {
    return `dash-${++sent}`;
  },
  timestamp: now.toISOString(),
  platform: 'internal',
  type: 'chat.command',
  source: { userId: 'system', username: 'dashboard', displayName: 'Dashboard' },
  data: {},
};

const enable = (game: GameId, values: Record<string, number> = {}) =>
  saveSettings(deps, game, { enabled: true, values } as Partial<GameSettings>);

async function give(user: string, balance: number) {
  await testDb.db
    .insert(loyaltyPoints)
    .values({ platform: 'twitch', userId: `id-${user}`, username: user, balance });
}

async function balance(user: string): Promise<number> {
  const [row] = await testDb.db
    .select()
    .from(loyaltyPoints)
    .where(eq(loyaltyPoints.userId, `id-${user}`));
  return row?.balance ?? 0;
}

const rounds = (game: string) =>
  testDb.db.select().from(gameRounds).where(eq(gameRounds.game, game)).orderBy(asc(gameRounds.id));

const chatLines = () =>
  published.filter((c) => c.type === 'chat.send').map((c) => String(c.payload.message));

beforeAll(async () => {
  testDb = await startTestDatabase();
}, 120_000);

afterAll(async () => {
  await testDb.stop();
});

beforeEach(async () => {
  await testDb.reset();
  invalidateAutomodRulesCache();
  published = [];
  dice = 0;
  now = new Date('2026-05-01T12:00:00Z');
  const publisher = {
    publish: vi.fn(async (_channel: string, message: string) => {
      published.push(JSON.parse(message));
      return 1;
    }),
  } as unknown as Redis;
  deps = { db: testDb.db, publisher, now: () => now, random: () => dice };
});

describe('switches', () => {
  it('does nothing at all while a game is off', async () => {
    await give('ana', 500);
    await playSlots(deps, chat('ana'), '50');
    await castLine(deps, chat('ana'));
    await joinHeist(deps, chat('ana'), '50');
    expect((await startBoss(deps, dashboard)).ok).toBe(false);
    expect(await balance('ana')).toBe(500);
    expect(published).toEqual([]);
  });

  it('enables the seeded command with the game, and keeps !guess while any guess game is on', async () => {
    const seed = async (name: string, stepType: string) => {
      const [a] = await testDb.db.insert(actions).values({ name, enabled: false }).returning();
      await testDb.db.insert(actionSteps).values({ actionId: a.id, position: 0, stepType });
      await testDb.db
        .insert(triggers)
        .values({ actionId: a.id, triggerType: 'event', conditionTree: null });
    };
    await seed('!wordgame', 'word.start');
    await seed('!trivia', 'trivia.start');
    await seed('!guess', 'guess.submit');
    const enabled = async () =>
      Object.fromEntries((await testDb.db.select().from(actions)).map((a) => [a.name, a.enabled]));

    await enable('word');
    await enable('trivia');
    expect(await enabled()).toEqual({ '!wordgame': true, '!trivia': true, '!guess': true });
    await saveSettings(deps, 'word', { enabled: false });
    expect(await enabled()).toEqual({ '!wordgame': false, '!trivia': true, '!guess': true });
    await saveSettings(deps, 'trivia', { enabled: false });
    expect(await enabled()).toEqual({ '!wordgame': false, '!trivia': false, '!guess': false });
  });
});

describe('slots and fishing', () => {
  it('takes the bet, pays the win and logs both', async () => {
    await enable('slots');
    await give('ana', 100);
    dice = 0.999; // three sevens, 200x
    await playSlots(deps, chat('ana'), '10');
    expect(await balance('ana')).toBe(100 - 10 + 2000);
    const ledger = await testDb.db.select().from(loyaltyLedger).orderBy(asc(loyaltyLedger.id));
    expect(ledger.map((l) => [l.reason, l.delta])).toEqual([
      ['slots-bet', -10],
      ['slots-win', 2000],
    ]);
  });

  it('refuses a bet the viewer cannot cover, and bets outside the limits', async () => {
    await enable('slots', { minBet: 10, maxBet: 100 });
    await give('ana', 20);
    for (const bet of ['50', '5', '101', '-10', '1.5', 'all', undefined]) {
      await playSlots(deps, chat('ana'), bet);
    }
    expect(await balance('ana')).toBe(20);
    expect(await testDb.db.select().from(loyaltyLedger)).toEqual([]);
  });

  it('cannot spend the same points twice when messages arrive together', async () => {
    await enable('slots', { cooldownSeconds: 0, maxPerHour: 0, minBet: 10 });
    await give('ana', 10);
    // Three different reels, so nothing is won back.
    let reel = 0;
    deps.random = () => [0, 0.4, 0.9][reel++ % 3];
    await Promise.all(Array.from({ length: 8 }, () => playSlots(deps, chat('ana'), '10')));
    expect(await testDb.db.select().from(loyaltyLedger)).toHaveLength(1);
    expect(await balance('ana')).toBe(0);
  });

  it('holds each viewer to the cooldown and the hourly limit', async () => {
    await enable('fishing', { cost: 10, cooldownSeconds: 30, maxPerHour: 2 });
    await give('ana', 100);
    const casts = async () =>
      (await testDb.db.select().from(loyaltyLedger).where(eq(loyaltyLedger.reason, 'fishing-bait')))
        .length;

    await Promise.all([castLine(deps, chat('ana')), castLine(deps, chat('ana'))]);
    expect(await casts()).toBe(1);
    later(29);
    await castLine(deps, chat('ana'));
    expect(await casts()).toBe(1);
    later(1);
    await castLine(deps, chat('ana'));
    expect(await casts()).toBe(2);
    later(300);
    await castLine(deps, chat('ana'));
    expect(await casts()).toBe(2); // hourly limit
    later(3600);
    await castLine(deps, chat('ana'));
    expect(await casts()).toBe(3);
  });

  it('shows "A viewer" for a name the word rules catch', async () => {
    await testDb.db
      .insert(automodRules)
      .values({ name: 'no', ruleType: 'word', pattern: 'rudeword', enabled: true });
    await enable('fishing');
    await give('rudeword99', 100);
    await castLine(deps, chat('rudeword99'));
    const push = published.find((c) => c.type === 'overlay.trigger');
    expect(push?.payload.data).toMatchObject({ name: 'A viewer' });
  });
});

describe('replays, refusals and a full screen', () => {
  it('plays one event once, however often it arrives', async () => {
    await enable('slots', { cooldownSeconds: 0, maxPerHour: 0 });
    await enable('boss', { attackCost: 10 });
    await give('ana', 100);
    const bet = chat('ana');
    await playSlots(deps, bet, '10');
    await playSlots(deps, bet, '10');
    await startBoss(deps, dashboard);
    const hit = chat('ana');
    await attackBoss(deps, hit);
    await attackBoss(deps, hit);
    const spent = await testDb.db.select().from(loyaltyLedger).where(eq(loyaltyLedger.delta, -10));
    expect(spent).toHaveLength(2);
  });

  it('says no to a viewer once per cooldown', async () => {
    await enable('slots');
    for (let i = 0; i < 5; i++) await playSlots(deps, chat('ana'), 'all');
    await playSlots(deps, chat('bo'), 'all');
    expect(chatLines()).toHaveLength(2);
    later(30);
    await playSlots(deps, chat('ana'), 'all');
    expect(chatLines()).toHaveLength(3);
  });

  it('tells results in chat, combined, once the overlay has a long line', async () => {
    await enable('slots', { cooldownSeconds: 0, maxPerHour: 0, minBet: 10 });
    await give('ana', 1000);
    for (let i = 0; i < MAX_WAITING_PLAYS + 3; i++) await playSlots(deps, chat('ana'), '10');
    expect(published.filter((c) => c.type === 'overlay.trigger')).toHaveLength(MAX_WAITING_PLAYS);
    await flushPlays(deps);
    expect(chatLines()).toHaveLength(1);
    expect(chatLines()[0].split(' | ')).toHaveLength(3);
  });

  it('clears old rounds but not a prize still owed', async () => {
    const old = new Date(now.getTime() - ROUND_HISTORY_MS - 1000);
    const row = (secret: Record<string, unknown>) => ({
      game: 'wheel',
      lane: 'wheel',
      status: 'done',
      state: {},
      secret,
      endedAt: old,
    });
    const [first] = await testDb.db
      .insert(gameRounds)
      .values([row({}), row({ actionPending: true })])
      .returning();
    await testDb.db.insert(gamePlayers).values({
      roundId: first.id,
      platform: 'twitch',
      userId: 'u',
      username: 'u',
      screenName: 'u',
    });
    await pruneGameData(deps);
    expect(await rounds('wheel')).toHaveLength(1);
    expect(await testDb.db.select().from(gamePlayers)).toEqual([]);
  });
});

describe('boss fight', () => {
  it('splits the pool by damage when the boss falls', async () => {
    await enable('boss', { bossHp: 100, minDamage: 25, maxDamage: 75, rewardPool: 1000 });
    await startBoss(deps, dashboard);
    await attackBoss(deps, chat('ana')); // 25
    later(5);
    dice = 0.999; // 75
    await attackBoss(deps, chat('bo'));
    expect(await balance('ana')).toBe(250);
    expect(await balance('bo')).toBe(750);
    expect((await rounds('boss'))[0]).toMatchObject({
      status: 'done',
      state: { phase: 'won', hp: 0 },
    });
    later(1);
    await attackBoss(deps, chat('cy'));
    expect(await balance('cy')).toBe(0);
  });

  it('pays the whole pool out when it does not divide evenly', async () => {
    await enable('boss', { bossHp: 75, minDamage: 25, maxDamage: 25, rewardPool: 100 });
    await startBoss(deps, dashboard);
    for (const name of ['ana', 'bo', 'cy']) {
      await attackBoss(deps, chat(name));
      later(5);
    }
    expect([await balance('ana'), await balance('bo'), await balance('cy')]).toEqual([34, 33, 33]);
    expect(chatLines().at(-1)).toContain('100 points');
  });

  it('refunds attack costs when time runs out, and ignores late attacks', async () => {
    await enable('boss', { attackCost: 20, fightSeconds: 60, restSeconds: 100 });
    await give('ana', 100);
    await startBoss(deps, dashboard);
    await attackBoss(deps, chat('ana'));
    expect(await balance('ana')).toBe(80);
    later(60);
    await attackBoss(deps, chat('ana'));
    expect(await balance('ana')).toBe(80);
    await settleBoss(deps);
    await settleBoss(deps);
    expect(await balance('ana')).toBe(100);
    expect((await rounds('boss'))[0].state).toMatchObject({ phase: 'escaped' });
    // Rest period.
    expect((await startBoss(deps, dashboard)).ok).toBe(false);
    later(101);
    expect((await startBoss(deps, dashboard)).ok).toBe(true);
  });

  it('pays a new player when unrelated points rows already exist', async () => {
    // The attacker's game_players row gets id 1, which is taken in loyalty_points.
    await give('old', 5);
    await give('older', 5);
    await enable('boss', { bossHp: 10, rewardPool: 100 });
    await startBoss(deps, dashboard);
    await attackBoss(deps, chat('new'));
    expect([await balance('new'), await balance('old')]).toEqual([100, 5]);
  });

  it('never pays a paid attacker more than they spent', async () => {
    await enable('boss', { bossHp: 10, attackCost: 20, rewardPool: 1000 });
    await give('ana', 100);
    await startBoss(deps, dashboard);
    await attackBoss(deps, chat('ana'));
    expect(await balance('ana')).toBe(80 + 19);
  });

  it('refunds when the fight is switched off', async () => {
    await enable('boss', { attackCost: 20 });
    await give('ana', 100);
    await startBoss(deps, dashboard);
    await attackBoss(deps, chat('ana'));
    await saveSettings(deps, 'boss', { enabled: false });
    expect(await balance('ana')).toBe(100);
    expect((await rounds('boss'))[0].status).toBe('cancelled');
  });
});

describe('heist', () => {
  it('takes stakes on joining, once each, and pays the escapers', async () => {
    await enable('heist', { joinSeconds: 60, payoutPercent: 200, minCrew: 2 });
    await give('ana', 100);
    await give('bo', 100);
    await joinHeist(deps, chat('ana'), '50');
    await joinHeist(deps, chat('ana'), '50');
    await joinHeist(deps, chat('bo'), '100');
    expect([await balance('ana'), await balance('bo')]).toEqual([50, 0]);
    later(60);
    await joinHeist(deps, chat('cy'), '10'); // too late
    dice = 0; // everyone escapes
    await settleHeist(deps);
    expect([await balance('ana'), await balance('bo')]).toEqual([150, 200]);
    // Paid once: cancelling while the story plays refunds nothing more.
    await cancelGame(deps, 'heist');
    await settleHeist(deps);
    expect([await balance('ana'), await balance('bo')]).toEqual([150, 200]);
  });

  it('pays nothing to a crew that is caught, then announces after the story', async () => {
    await enable('heist', { minCrew: 1 });
    await give('ana', 100);
    await joinHeist(deps, chat('ana'), '40');
    later(60);
    dice = 0.999;
    await settleHeist(deps);
    expect(await balance('ana')).toBe(60);
    expect(chatLines().some((l) => l.includes('caught'))).toBe(false);
    later(12);
    await settleHeist(deps);
    expect(chatLines().at(-1)).toContain('caught');
    expect((await rounds('heist'))[0].status).toBe('done');
  });

  it('refunds a crew that is too small', async () => {
    await enable('heist', { minCrew: 3 });
    await give('ana', 100);
    await joinHeist(deps, chat('ana'), '40');
    later(60);
    await settleHeist(deps);
    expect(await balance('ana')).toBe(100);
  });

  it('rests only briefly after a heist that was called off', async () => {
    await enable('heist', { minCrew: 2, restSeconds: 3000 });
    await give('ana', 100);
    await joinHeist(deps, chat('ana'), '10');
    later(60);
    await settleHeist(deps);
    later(29);
    await joinHeist(deps, chat('ana'), '10');
    expect(await rounds('heist')).toHaveLength(1);
    later(1);
    await joinHeist(deps, chat('ana'), '10');
    expect(await rounds('heist')).toHaveLength(2);
  });

  it('applies the per-viewer limit to joining', async () => {
    await enable('heist', { minCrew: 1, restSeconds: 0, maxPerHour: 1 });
    await give('ana', 100);
    await joinHeist(deps, chat('ana'), '10');
    later(60);
    dice = 0.999;
    await settleHeist(deps);
    later(12);
    await settleHeist(deps);
    await joinHeist(deps, chat('ana'), '10');
    expect(await balance('ana')).toBe(90);
    expect(await rounds('heist')).toHaveLength(1);
  });

  it('leaves no empty heist behind for someone who cannot afford it', async () => {
    await enable('heist');
    await give('ana', 5);
    await joinHeist(deps, chat('ana'), '40');
    expect(await rounds('heist')).toEqual([]);
    expect(await balance('ana')).toBe(5);
  });
});

describe('guessing games', () => {
  it('pays the first right answer only, and keeps the answer out of the state until then', async () => {
    await enable('trivia', { reward: 75 });
    await startGuessGame(deps, dashboard, 'trivia');
    const [round] = await rounds('trivia');
    expect(round.state).not.toHaveProperty('answer');
    const right = Number(round.secret.answerIndex);
    const letter = (i: number) => 'abcd'[i];

    await submitGuess(deps, chat('ana'), letter((right + 1) % 4));
    await submitGuess(deps, chat('ana'), letter(right)); // one answer each
    expect(await balance('ana')).toBe(0);
    later(5);
    await Promise.all([
      submitGuess(deps, chat('bo'), letter(right)),
      submitGuess(deps, chat('cy'), letter(right)),
    ]);
    expect((await balance('bo')) + (await balance('cy'))).toBe(75);
    expect((await rounds('trivia'))[0].state).toMatchObject({
      phase: 'won',
      answer: round.secret.answer,
    });
    expect(
      await testDb.db.select().from(gamePlayers).where(eq(gamePlayers.roundId, round.id)),
    ).toHaveLength(2);
  });

  it('runs one guessing game at a time and reveals the answer when time is up', async () => {
    await enable('trivia', { roundSeconds: 30 });
    await enable('word');
    expect((await startGuessGame(deps, dashboard, 'trivia')).ok).toBe(true);
    expect((await startGuessGame(deps, dashboard, 'word')).ok).toBe(false);
    later(30);
    await submitGuess(deps, chat('ana'), 'a');
    await settleGuess(deps);
    expect((await rounds('trivia'))[0].state).toMatchObject({ phase: 'lost', winner: null });
    expect(await balance('ana')).toBe(0);
  });

  it('only takes real words, and ends after the last row', async () => {
    await enable('word', { maxRows: 3, cooldownSeconds: 0 });
    await startGuessGame(deps, dashboard, 'word'); // dice 0: the first answer word
    const [{ secret }] = await rounds('word');
    const others = ['zebra', 'ghost', 'money', 'piano'].filter((w) => w !== secret.answer);
    await submitGuess(deps, chat('ana'), 'qqqqq');
    await submitGuess(deps, chat('ana'), 'toolong');
    expect((await rounds('word'))[0].state.rows).toEqual([]);
    for (const w of others.slice(0, 3)) await submitGuess(deps, chat('ana'), w);
    expect((await rounds('word'))[0]).toMatchObject({ status: 'done', state: { phase: 'lost' } });
  });
});

describe('guess the emote', () => {
  it('takes the emote from the own list', async () => {
    const custom = { name: 'Mine', url: 'https://example.com/a.png' };
    await saveSettings(deps, 'emote', { enabled: true, emotes: [custom] });
    await startGuessGame(deps, dashboard, 'emote');
    expect((await rounds('emote'))[0].secret).toMatchObject({
      answer: 'Mine',
      imageUrl: custom.url,
    });
  });
});

describe('prize wheel', () => {
  const addWheel = (values: Partial<typeof prizeWheels.$inferInsert> = {}) =>
    testDb.db
      .insert(prizeWheels)
      .values({
        name: 'Prizes',
        entries: [
          { label: 'Nothing', weight: 3, color: '#38bdf8', actionId: null },
          { label: 'Hydrate', weight: 1, color: '#fbbf24', actionId: 7 },
        ],
        ...values,
      })
      .returning();

  it('draws by weight, then runs the entry action once when the spin ends', async () => {
    await enable('wheel', { spinSeconds: 8 });
    await addWheel();
    const run = vi.fn(async () => {});
    dice = 0.75; // past Nothing's three quarters
    await spinWheel(deps, chat('ana'));
    await settleWheel(deps, run);
    expect(run).not.toHaveBeenCalled();
    later(8);
    await settleWheel(deps, run);
    await settleWheel(deps, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ data: expect.objectContaining({ wheelPrize: 'Hydrate' }) }),
      1,
    );
  });

  it('lets a prize spin the wheel again up to five spins in a row', async () => {
    await enable('wheel', { spinSeconds: 8 });
    await addWheel();
    const spins: boolean[] = [];
    for (let depth = 0; depth < 7; depth++) {
      const event = { ...chat('ana'), type: 'redeem' as const, id: `spin${depth}` };
      spins.push((await spinWheel(deps, event, { depth })).ok);
    }
    expect(spins).toEqual([true, true, true, true, true, false, false]);
  });

  it('does not wait for the prize action', async () => {
    await enable('wheel', { spinSeconds: 8 });
    await addWheel();
    dice = 0.75;
    await spinWheel(deps, chat('ana'));
    later(8);
    await settleWheel(deps, () => new Promise<void>(() => {}));
    expect(chatLines().at(-1)).toContain('landed on');
  });

  it('keeps the prize through a Redis error and a restart, and pays it once', async () => {
    await enable('wheel', { spinSeconds: 8 });
    await addWheel();
    dice = 0.75;
    await spinWheel(deps, chat('ana'));
    later(8);
    const publish = vi.mocked(deps.publisher.publish);
    const run = vi.fn(async () => {});
    // Saved as done, then the process dies before the action is started.
    await expect(
      settleWheel(
        {
          ...deps,
          db: new Proxy(deps.db, {
            get: (db, key) => {
              if (key === 'select') {
                return () => {
                  throw new Error('gone');
                };
              }
              return Reflect.get(db, key);
            },
          }),
        },
        run,
      ),
    ).rejects.toThrow('gone');
    expect(run).not.toHaveBeenCalled();
    // After the restart Redis is still down: the action starts all the same.
    publish.mockRejectedValue(new Error('redis down'));
    await expect(settleWheel(deps, run)).resolves.toBeUndefined();
    await Promise.all([runPendingPrizes(deps, run), runPendingPrizes(deps, run)]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('saves the raffle winner and makes them the target of the action', async () => {
    await enable('wheel', { spinSeconds: 8 });
    const [action] = await testDb.db.insert(actions).values({ name: 'prize' }).returning();
    await addWheel({ name: 'Raffle', source: 'raffle', entries: [], actionId: action.id });
    const [raffle] = await testDb.db
      .insert(raffles)
      .values({ name: 'r', status: 'open' })
      .returning();
    await testDb.db
      .insert(raffleEntries)
      .values({ raffleId: raffle.id, platform: 'youtube', userId: 'yt-1', username: 'winner' });
    await spinWheel(deps, chat('mod', ['Raffle'], 'moderator'), { name: 'Raffle' });
    later(8);
    const run = vi.fn(async () => {});
    await settleWheel(deps, run);
    expect((await rounds('wheel'))[0].secret.entrant).toEqual({
      platform: 'youtube',
      userId: 'yt-1',
      username: 'winner',
      displayName: 'winner',
    });
    expect(run).toHaveBeenCalledWith(
      action.id,
      expect.objectContaining({
        platform: 'youtube',
        source: { userId: 'yt-1', username: 'winner', displayName: 'winner' },
        data: expect.objectContaining({
          args: ['winner'],
          targetUsername: 'winner',
          userLevel: 'everyone',
        }),
      }),
      1,
    );
  });

  it('queues a second spin rather than dropping it', async () => {
    await enable('wheel', { spinSeconds: 8 });
    await addWheel();
    await spinWheel(deps, chat('ana'));
    expect(await spinWheel(deps, chat('bo'))).toEqual({ ok: true, queued: true });
    expect(await promoteSpin(deps)).toBeNull();
    later(8);
    await settleWheel(deps, async () => {});
    expect(await promoteSpin(deps)).toBeNull(); // the result is still on screen
    later(8);
    expect(await promoteSpin(deps)).toMatchObject({ status: 'open' });
  });

  it('limits chat spins but never turns away a redemption', async () => {
    await enable('wheel', { maxPerHour: 1 });
    await addWheel();
    await spinWheel(deps, chat('ana'));
    expect((await spinWheel(deps, chat('ana'))).ok).toBe(false);
    expect((await spinWheel(deps, { ...chat('ana'), type: 'redeem' })).ok).toBe(true);
  });

  it('spins the raffle entrants, leaving out anyone banned', async () => {
    await enable('wheel');
    await addWheel({ name: 'Raffle', source: 'raffle', entries: [] });
    const [raffle] = await testDb.db
      .insert(raffles)
      .values({ name: 'r', status: 'open' })
      .returning();
    for (const user of ['ana', 'troll']) {
      await testDb.db
        .insert(raffleEntries)
        .values({ raffleId: raffle.id, platform: 'twitch', userId: `id-${user}`, username: user });
    }
    await testDb.db
      .insert(events)
      .values({ platform: 'twitch', type: 'ban', sourceUserId: 'id-troll', createdAt: now });
    await spinWheel(deps, dashboard, { name: 'raffle' });
    const [round] = await rounds('wheel');
    expect((round.state.slices as { label: string }[]).map((s) => s.label)).toEqual(['ana']);
  });

  it('does not treat a typed wheel name as a pattern', async () => {
    await enable('wheel');
    await addWheel();
    expect((await spinWheel(deps, dashboard, { name: '%' })).ok).toBe(false);
    expect(
      await testDb.db
        .select()
        .from(gameRounds)
        .where(and(eq(gameRounds.game, 'wheel'))),
    ).toEqual([]);
  });
});
