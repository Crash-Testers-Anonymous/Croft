/**
 * The game effects engine against real Postgres and Valkey: points are taken once and given back
 * once, a restart loses nothing, timed effects are always undone, and a guest's events touch nothing
 * else. The connectors are played by a small fake that answers operations like the real ones do.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  gameEffectBlocks,
  gameEffectRequests,
  gameEffectSettings,
  gameEffects,
  getViewerStanding,
  guestChannels,
  loyaltyLedger,
  loyaltyPoints,
  platformAccounts,
  streamSessions,
} from '@streamtool/db';
import {
  COMMANDS_CHANNEL,
  encryptSecret,
  type GameOp,
  type GameOpResult,
  type OutboundCommand,
  runGameOp,
  type StreamEvent,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import type { GameEffects as Engine } from '../src/game-effects/engine.js';
import * as store from '../src/game-effects/store.js';

type Answer = Omit<GameOpResult, 'opId'> | 'silence' | 'not there';

let testDb: TestDatabase;
let valkey: StartedTestContainer;
let redis: Redis;
let commands: Redis;
let twitch: Server;
let twitchCalls: string[];
let twitchLogin: string;
let GameEffects: typeof Engine;
let guests: typeof import('../src/game-effects/guests.js');

let ops: GameOp[];
let chat: string[];
let guestChat: Array<{ guestId: number; message: string }>;
let redemptions: string[];
let onOp: (op: GameOp) => Answer;
let onRedemption: () => Answer;
let engines: Engine[];

const db = () => testDb.db;
const timings = {
  tickMs: 40,
  pickUpMs: 300,
  reportMs: 700,
  undoRetryMs: 60,
  refundRetryMs: 100,
  guestLeaveMs: 0,
};

beforeAll(async () => {
  process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
  twitch = createServer((req, res) => {
    twitchCalls.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/oauth2/token') {
      res.end(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1' }));
    } else if (req.url === '/helix/users') {
      const user = { id: '777', login: twitchLogin, display_name: twitchLogin.toUpperCase() };
      res.end(JSON.stringify({ data: [user] }));
    } else res.end('{}');
  });
  await new Promise<void>((resolve) => twitch.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(twitch.address() as AddressInfo).port}`;
  process.env.TWITCH_ID_URL = base;
  process.env.TWITCH_API_URL = base;
  ({ GameEffects } = await import('../src/game-effects/engine.js'));
  guests = await import('../src/game-effects/guests.js');

  [testDb, valkey] = await Promise.all([
    startTestDatabase(),
    new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
  ]);
  const address = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
  redis = new Redis(address);
  commands = new Redis(address);
  await commands.subscribe(COMMANDS_CHANNEL);
  commands.on('message', (_channel, raw) => {
    const command = JSON.parse(raw) as OutboundCommand;
    const { payload } = command;
    if (command.type === 'chat.send') chat.push(String(payload.message));
    if (command.type === 'guest.chat.send') {
      guestChat.push(payload as { guestId: number; message: string });
    }
    const isRedemption = command.type === 'twitch.redemption.update';
    if (command.type !== 'game.op' && !isRedemption) return;
    const answer = isRedemption ? onRedemption() : onOp(payload as unknown as GameOp);
    if (answer === 'not there') return;
    void runGameOp(redis, String(payload.opId), 'fake', () => {
      if (isRedemption) redemptions.push(String(payload.status));
      else ops.push(payload as unknown as GameOp);
      return answer === 'silence' ? new Promise(() => {}) : Promise.resolve(answer);
    });
  });
}, 180_000);

afterAll(async () => {
  redis?.disconnect();
  commands?.disconnect();
  twitch?.close();
  await Promise.all([testDb?.stop(), valkey?.stop()]);
});

let gameId: number;
let effect: Record<string, typeof gameEffects.$inferSelect>;

beforeEach(async () => {
  await testDb.reset();
  await redis.flushall();
  ops = [];
  chat = [];
  guestChat = [];
  redemptions = [];
  engines = [];
  twitchCalls = [];
  twitchLogin = 'friend';
  onOp = (op) => (op.captures ? { ok: true, values: [{ clock: '1000' }] } : { ok: true });
  onRedemption = () => ({ ok: true });
  const game = await store.addGame(db(), { packId: 'minecraft', playerName: 'Steve' });
  gameId = game.id;
  await store.updateSettings(db(), { enabled: true });
  await db().insert(streamSessions).values({ platform: 'twitch' });
  await db()
    .insert(loyaltyPoints)
    .values({ platform: 'twitch', userId: 'u1', username: 'ann', balance: 1000 });
  await db().update(gameEffects).set({ cooldownSeconds: 0 });
  await reload();
});

afterEach(async () => {
  await Promise.all(engines.map((e) => e.stop()));
});

async function reload() {
  const rows = await store.listEffects(db(), gameId);
  effect = Object.fromEntries(rows.map((e) => [e.key, e]));
}
function engine(): Engine {
  const e = new GameEffects(db(), redis, timings);
  engines.push(e);
  return e;
}
function running(): Engine {
  const e = engine();
  e.start();
  return e;
}
const ann = {
  platform: 'twitch',
  userId: 'u1',
  username: 'ann',
  displayName: 'Ann',
  level: 'everyone' as const,
};
const ask = (e: Engine, words: string, who = ann, ref: string = randomUUID()) =>
  e.ask(who, words.split(' '), ref);
const rows = () => db().select().from(gameEffectRequests).orderBy(gameEffectRequests.id);
const balance = async (userId = 'u1') =>
  (await db().select().from(loyaltyPoints).where(eq(loyaltyPoints.userId, userId)))[0]?.balance;
const ledger = async () => (await db().select().from(loyaltyLedger)).map((l) => l.delta);
const status = (value: string, i = 0) =>
  vi.waitFor(async () => expect((await rows())[i]?.status).toBe(value), {
    timeout: 10_000,
    interval: 25,
  });
const event = (over: Partial<StreamEvent>): StreamEvent => ({
  id: randomUUID(),
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: 'chat.message',
  source: { userId: 'u1', username: 'ann', displayName: 'Ann' },
  data: {},
  ...over,
});
const cheer = (text: string, bits: number) =>
  event({ data: { text, bits, messageId: randomUUID() } });

describe('paying with points', () => {
  it('takes them once, runs the effect, and keeps them', async () => {
    const e = running();
    expect(await ask(e, 'mob witch')).toMatchObject({ ok: true });
    await status('done');
    expect(ops.map((o) => o.commands?.[0].run)).toEqual([
      'execute at Steve run summon minecraft:witch ~2 ~ ~2',
    ]);
    expect(await balance()).toBe(700);
    expect(await ledger()).toEqual([-300]);
  });

  it('takes nothing for a refusal', async () => {
    const e = running();
    expect((await ask(e, 'mob dragon')).message).toContain('pick one of');
    expect((await ask(e, 'nonsense')).ok).toBe(false);
    expect((await ask(e, 'mob', { ...ann, userId: 'poor' })).message).toContain('costs 300');
    expect(await rows()).toEqual([]);
    expect(await ledger()).toEqual([]);
  });

  it('does not run or charge the same message twice', async () => {
    const e = running();
    await Promise.all([1, 2, 3].map(() => ask(e, 'mob', ann, 'event:same')));
    await status('done');
    expect(await rows()).toHaveLength(1);
    expect(await balance()).toBe(700);
  });

  it('cannot be overdrawn by many requests at once', async () => {
    const e = engine();
    const answers = await Promise.all(Array.from({ length: 10 }, () => ask(e, 'mob')));
    expect(answers.filter((a) => a.ok)).toHaveLength(3);
    expect(await balance()).toBe(100);
  });

  it('gives them back once when the game says no, also with two engines looking', async () => {
    onOp = () => ({ ok: false, touched: false, error: 'the game said: No player was found' });
    const e = running();
    running();
    await ask(e, 'mob');
    await status('refunded');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await balance()).toBe(1000);
    expect(await ledger()).toEqual([-300, 300]);
    expect(chat.filter((c) => c.includes('back'))).toHaveLength(1);
    expect(ops).toHaveLength(1);
  });

  it('gives them back when nobody is there, and a late connector may not run it any more', async () => {
    let late: GameOp | null = null;
    onOp = (op) => {
      late = op;
      return 'not there';
    };
    await ask(running(), 'mob');
    await status('refunded');
    expect(await balance()).toBe(1000);
    const run = vi.fn();
    await runGameOp(redis, (late as unknown as GameOp).opId, 'late', run);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('timed effects', () => {
  beforeEach(async () => {
    await db().update(gameEffects).set({ durationSeconds: 1 }).where(eq(gameEffects.key, 'speed'));
  });
  const phases = () => ops.map((o) => o.phase);

  it('are undone when the time is up', async () => {
    await ask(running(), 'speed');
    await status('running');
    expect(phases()).toEqual(['apply']);
    await status('done');
    await vi.waitFor(() => expect(phases()).toEqual(['apply', 'undo']));
    expect(ops[1].commands?.[0].run).toBe('effect clear Steve minecraft:speed');
    expect(await balance()).toBe(850);
  });

  it('are undone after a restart in the middle', async () => {
    const first = running();
    await ask(first, 'speed');
    await status('running');
    await first.stop();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(phases()).toEqual(['apply']);
    running();
    await status('done');
    await vi.waitFor(() => expect(phases()).toEqual(['apply', 'undo']));
    expect(await ledger()).toEqual([-150]);
  });

  it('carry on when core stops between sending and hearing the answer', async () => {
    let sent: GameOp | null = null;
    onOp = (op) => {
      sent = op;
      return 'not there';
    };
    const first = engine();
    await ask(first, 'speed');
    await first.kick();
    await first.stop();
    expect((await rows())[0]).toMatchObject({
      status: 'queued',
      phase: 'apply',
      undoState: 'stored',
    });
    // The game does it while core is away.
    onOp = () => ({ ok: true });
    const op = sent as unknown as GameOp;
    await runGameOp(redis, op.opId, 'fake', async () => {
      ops.push(op);
      return { ok: true };
    });
    running();
    await status('done');
    await vi.waitFor(() => expect(phases()).toEqual(['apply', 'undo']));
  });

  it('keep trying to undo until the game confirms it', async () => {
    let refusals = 3;
    onOp = (op) =>
      op.phase === 'undo' && refusals-- > 0
        ? { ok: false, error: 'server is restarting' }
        : { ok: true };
    await ask(running(), 'speed');
    await status('done');
    await vi.waitFor(() => expect(phases()).toEqual(['apply', 'undo', 'undo', 'undo', 'undo']));
  });

  it('are undone and given back when the game never answered', async () => {
    onOp = (op) => (op.phase === 'apply' ? 'silence' : { ok: true });
    await ask(running(), 'speed');
    await status('refunded');
    await vi.waitFor(() => expect(phases()).toEqual(['apply', 'undo']));
    expect(await balance()).toBe(1000);
  });

  it('put back what they read before', async () => {
    await db()
      .update(gameEffects)
      .set({ durationSeconds: 1 })
      .where(eq(gameEffects.key, 'midnight'));
    await ask(running(), 'midnight');
    await status('done');
    await vi.waitFor(() => expect(phases()).toEqual(['capture', 'apply', 'undo']));
    expect(ops[2].commands?.[0].run).toBe('time set 1000');
  });

  it('of the same kind wait for each other', async () => {
    const e = running();
    await ask(e, 'speed');
    await ask(e, 'speed');
    await status('running');
    expect((await rows())[1].status).toBe('queued');
    await status('done', 1);
    await vi.waitFor(() => expect(phases()).toEqual(['apply', 'undo', 'apply', 'undo']));
  });
});

describe('pause', () => {
  it('undoes and gives back what runs, keeps the queue, and goes on afterwards', async () => {
    await store.updateSettings(db(), { maxParallel: 1 });
    const e = running();
    await ask(e, 'speed');
    await status('running');
    await ask(e, 'friend');
    await e.setPaused(true);
    await status('refunded');
    await vi.waitFor(() => expect(ops.map((o) => o.phase)).toEqual(['apply', 'undo']));
    expect((await rows())[1].status).toBe('queued');
    expect((await ask(e, 'mob')).message).toContain('paused');
    expect(await balance()).toBe(900);
    await e.setPaused(false);
    await status('done', 1);
  });
});

describe('offline', () => {
  it('starts nothing, unless switched on; the try-out button does work', async () => {
    await db().update(streamSessions).set({ endedAt: new Date() });
    const e = running();
    expect((await ask(e, 'mob')).message).toContain('offline');
    await e.test(effect.mob.id);
    await status('done');
    await store.updateSettings(db(), { allowOffline: true });
    expect((await ask(e, 'mob')).ok).toBe(true);
    await status('done', 1);
  });

  it('starts nothing when the stream ends while the engine is looking', async () => {
    const e = engine();
    const kick = vi.spyOn(e, 'kick').mockResolvedValue();
    await ask(e, 'mob');
    kick.mockRestore();
    // Runs right after the engine has read that the stream is live.
    const keepSessions = vi.spyOn(guests, 'keepSessions').mockImplementationOnce(async () => {
      await db().update(streamSessions).set({ endedAt: new Date() });
    });
    await e.kick();
    expect(keepSessions).toHaveBeenCalled();
    keepSessions.mockRestore();
    expect((await rows())[0]).toMatchObject({ status: 'queued', phase: null });
  });

  it('holds what was waiting when the stream ended, and gives it back after a while', async () => {
    const e = engine();
    // Asking wakes the engine; here it looks only once the stream has ended.
    const kick = vi.spyOn(e, 'kick').mockResolvedValue();
    await ask(e, 'mob');
    kick.mockRestore();
    await db().update(streamSessions).set({ endedAt: new Date() });
    await e.kick();
    expect(ops).toEqual([]);
    await db().update(gameEffectSettings).set({ maxWaitSeconds: 0 });
    e.start();
    await status('refunded');
    expect(await balance()).toBe(1000);
    expect(ops).toEqual([]);
  });
});

describe('money', () => {
  beforeEach(async () => {
    await db()
      .update(gameEffects)
      .set({ priceBits: 100, priceTip: 5, rewardTitle: 'Spawn mob' })
      .where(eq(gameEffects.key, 'mob'));
  });

  it('runs an effect for bits and takes no points', async () => {
    await running().onEvent(cheer('Cheer100 mob creeper', 100));
    await status('done');
    expect(ops[0].commands?.[0].run).toContain('creeper');
    expect(await balance()).toBe(1000);
  });

  it('gives points instead of bits it cannot give back, and says so', async () => {
    onOp = () => ({ ok: false, error: 'no' });
    const e = running();
    const message = cheer('Cheer100 mob', 100);
    await e.onEvent(message);
    await e.onEvent(message);
    await status('refunded');
    expect(await balance()).toBe(1100);
    expect(chat.some((c) => c.includes('cannot give bits back') && c.includes('100 points'))).toBe(
      true,
    );
    expect(await rows()).toHaveLength(1);
  });

  it('leaves an ordinary cheer alone', async () => {
    await running().onEvent(cheer('Cheer50 great mob fight', 50));
    await running().onEvent(cheer('Cheer50 mob', 50));
    expect(await rows()).toEqual([]);
  });

  it('puts the points of a Ko-fi tip with the viewer of that name', async () => {
    onOp = () => ({ ok: false, error: 'no' });
    await running().onEvent(
      event({
        type: 'donation',
        platform: 'kofi',
        source: { userId: 'kofi:1', username: 'Ann', displayName: 'Ann' },
        data: { amount: 5, currency: 'USD', message: 'mob' },
      }),
    );
    await status('refunded');
    expect(await balance()).toBe(1500);
  });

  const redeem = () =>
    event({
      type: 'redeem',
      data: { redemptionId: randomUUID(), rewardId: 'w', rewardTitle: 'Spawn Mob', cost: 500 },
    });

  it('fulfils a timed effect only when it is over, so that a pause can still cancel it', async () => {
    await db()
      .update(gameEffects)
      .set({ rewardTitle: 'Run', durationSeconds: 1 })
      .where(eq(gameEffects.key, 'speed'));
    const run = () => {
      const data = { redemptionId: randomUUID(), rewardId: 'w', rewardTitle: 'Run', cost: 5 };
      return event({ type: 'redeem', data });
    };
    const e = running();
    await e.onEvent(run());
    await status('running');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(redemptions).toEqual([]);
    await status('done');
    await vi.waitFor(() => expect(redemptions).toEqual(['FULFILLED']));

    await e.onEvent(run());
    await status('running', 1);
    await e.setPaused(true);
    await status('refunded', 1);
    expect(redemptions).toEqual(['FULFILLED', 'CANCELED']);
    expect((await rows())[1].refundKind).toBe('channel_points');
  });

  it('gives points at once, and says why, when Twitch permission is missing', async () => {
    onOp = () => ({ ok: false, error: 'no' });
    onRedemption = () => ({ ok: false, error: 'no permission' });
    await running().onEvent(redeem());
    await status('refunded');
    expect(await balance()).toBe(1300);
    expect(redemptions).toEqual(['CANCELED']);
    expect((await rows())[0].error).toContain('no Twitch permission');
    const text = chat.join(' ');
    expect(text).toContain('no Twitch permission');
    expect(text).toContain('cannot give channel points back');
    expect(text).not.toContain('guest');
  });

  it('points that go back do not raise the viewer rank', async () => {
    const { points } = await getViewerStanding(db(), 'twitch', 'u1');
    onOp = () => ({ ok: false, error: 'no' });
    await ask(running(), 'mob');
    await status('refunded');
    expect(await balance()).toBe(1000);
    expect((await getViewerStanding(db(), 'twitch', 'u1')).points).toBe(points);
  });

  it('gives points for a paid event that came in too late, once, and ignores an old command', async () => {
    const sentAt = new Date(Date.now() - 20 * 60_000).toISOString();
    const data = { amountMicros: '5000000', currency: 'USD', comment: 'mob', sentAt };
    const old = () =>
      event({ platform: 'youtube', type: 'superchat', data: { ...data, messageId: 'yt-1' } });
    const e = running();
    await e.onEvent(old());
    await e.onEvent(old()); // a new event id, the same message
    await status('refunded');
    expect(ops).toEqual([]);
    expect(await rows()).toHaveLength(1);
    expect((await ledger()).filter((d) => d > 0)).toEqual([500]);
  });

  it('keeps a paid event when the database fails, and pays it once later', async () => {
    const e = running();
    const add = vi.spyOn(store, 'getSettings').mockRejectedValueOnce(new Error('db away'));
    await e.receive(cheer('Cheer100 mob', 100));
    add.mockRestore();
    await status('done');
    expect(await rows()).toHaveLength(1);
    expect(await redis.llen('streamtool:game-effects:retry')).toBe(0);
  });

  it('ignores the copies of a Shared Chat', async () => {
    const e = running();
    const copy = cheer('Cheer100 mob', 100);
    copy.data.copiedFromRoom = '999';
    await e.onEvent(copy);
    expect(await rows()).toEqual([]);
  });

  it('fulfils a channel point redemption when the effect ran', async () => {
    await running().onEvent(redeem());
    await status('done');
    await vi.waitFor(() => expect(redemptions).toEqual(['FULFILLED']));
  });

  it('gives channel points back through Twitch, not as points', async () => {
    onOp = () => ({ ok: false, error: 'no' });
    await running().onEvent(redeem());
    await status('refunded');
    expect(redemptions).toEqual(['CANCELED']);
    expect(await balance()).toBe(1000);
  });

  it('gives points only when Twitch really refuses, not while it is away', async () => {
    onOp = () => ({ ok: false, error: 'no' });
    onRedemption = () => 'not there';
    await running().onEvent(redeem());
    await status('failed');
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await balance()).toBe(1000);
    onRedemption = () => ({ ok: false, error: 'refused' });
    await status('refunded');
    expect(await balance()).toBe(1300);
  });
});

describe('limits', () => {
  it('has a cooldown, a limit per viewer, and does not count what was given back', async () => {
    await db().update(gameEffects).set({ viewerLimit: 1 }).where(eq(gameEffects.key, 'mob'));
    onOp = () => ({ ok: false, error: 'no' });
    const e = running();
    await ask(e, 'mob');
    await status('refunded');
    onOp = () => ({ ok: true });
    expect((await ask(e, 'mob')).ok).toBe(true);
    await status('done', 1);
    expect((await ask(e, 'mob')).message).toContain('1x this stream');
    await db()
      .update(gameEffects)
      .set({ cooldownSeconds: 60 })
      .where(eq(gameEffects.key, 'friend'));
    expect((await ask(e, 'friend')).ok).toBe(true);
    expect((await ask(e, 'friend')).message).toContain('ready again in');
  });

  it('remembers from chat who is a mod, for requests that do not say', async () => {
    const e = running();
    await e.kick();
    await e.onEvent(event({ data: { text: 'hi', userLevel: 'moderator' } }));
    expect(await e.knownLevel(ann)).toBe('moderator');
    expect(await e.knownLevel({ ...ann, userId: 'other' })).toBe('everyone');
  });

  it('takes a banned viewer out of the queue and keeps them out', async () => {
    const e = engine();
    await ask(e, 'mob');
    await e.onEvent(event({ type: 'ban' }));
    await status('refunded');
    expect(ops).toEqual([]);
    expect((await ask(e, 'mob')).message).toContain('cannot request');
    await db()
      .update(gameEffectBlocks)
      .set({ until: new Date(Date.now() - 1000) });
    expect((await ask(e, 'mob')).ok).toBe(true);
  });

  it('lets a viewer in again when the ban is lifted', async () => {
    const e = engine();
    await e.onEvent(event({ type: 'ban' }));
    expect((await ask(e, 'mob')).ok).toBe(false);
    await e.onEvent(event({ type: 'unban' }));
    expect((await ask(e, 'mob')).ok).toBe(true);
  });

  it('forgets a role that somebody lost', async () => {
    const e = engine();
    await e.kick();
    await e.onEvent(event({ data: { text: 'hi', userLevel: 'moderator' } }));
    await e.onEvent(event({ data: { text: 'hi', userLevel: 'everyone' } }));
    expect(await e.knownLevel(ann)).toBe('everyone');
  });

  it('a waiting undo keeps its own effect busy, not the queue', async () => {
    await store.updateSettings(db(), { maxParallel: 1 });
    await db().update(gameEffects).set({ durationSeconds: 1 }).where(eq(gameEffects.key, 'speed'));
    onOp = (op) => (op.phase === 'undo' ? { ok: false, error: 'not here' } : { ok: true });
    const e = running();
    await ask(e, 'speed');
    await status('done');
    await ask(e, 'friend');
    await status('done', 1);
    expect((await rows())[0].undoState).toBe('due');
    await ask(e, 'speed');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await rows())[2].status).toBe('queued');
  });

  it('an undo that partly worked only repeats the rest', async () => {
    await db()
      .update(gameEffects)
      .set({ durationSeconds: 1 })
      .where(eq(gameEffects.key, 'mob_visit'));
    let tries = 0;
    onOp = (op) => {
      if (op.phase !== 'undo') return { ok: true };
      const [first] = op.commands ?? [];
      tries += 1;
      return tries < 3 ? { ok: false, confirmed: [first.run] } : { ok: true };
    };
    await ask(running(), 'mob visit');
    await vi.waitFor(async () => expect((await rows())[0].undoState).toBe('done'), 10_000);
    const undone = ops.filter((o) => o.phase === 'undo').map((o) => o.commands?.length);
    expect(undone).toEqual([3, 2, 1]);
  });
});

describe('surprises', () => {
  it('pick an effect that is switched on, and undo that one', async () => {
    await db().update(gameEffects).set({ enabled: false });
    for (const key of ['good_surprise', 'speed']) {
      await db()
        .update(gameEffects)
        .set({ enabled: true, durationSeconds: key === 'speed' ? 1 : 0 })
        .where(eq(gameEffects.key, key));
    }
    await ask(running(), 'good surprise');
    await status('done');
    expect((await rows())[0].effectName).toBe('Good surprise: Speed');
    await vi.waitFor(() => expect(ops.map((o) => o.phase)).toEqual(['apply', 'undo']));
  });

  it('respect what the picked effect allows', async () => {
    const e = engine();
    const only = (patch: object) =>
      db()
        .update(gameEffects)
        .set({ minLevel: 'everyone', viewerLimit: null, guestAllowed: true, ...patch })
        .where(eq(gameEffects.key, 'speed'));
    await db().update(gameEffects).set({ enabled: false });
    for (const key of ['good_surprise', 'speed']) {
      await db().update(gameEffects).set({ enabled: true }).where(eq(gameEffects.key, key));
    }
    e.start();
    await only({ minLevel: 'vip' });
    await ask(e, 'good surprise');
    await status('refunded');
    await only({ guestAllowed: false });
    const guest = await guests.startSession(db(), { login: 'friend' });
    await e.ask({ ...ann, guest }, ['good', 'surprise'], 'g');
    await status('refunded', 1);
    await only({ viewerLimit: 1 });
    await db().update(gameEffects).set({ durationSeconds: 1 }).where(eq(gameEffects.key, 'speed'));
    await ask(e, 'good surprise');
    await status('done', 2);
    expect((await ask(e, 'speed')).message).toContain('1x this stream');
    await ask(e, 'good surprise');
    await status('refunded', 3);
  });

  it('give the points back when there is nothing to pick', async () => {
    await db().update(gameEffects).set({ enabled: false });
    await db().update(gameEffects).set({ enabled: true }).where(eq(gameEffects.key, 'surprise'));
    await ask(running(), 'surprise');
    await status('refunded');
    expect(await balance()).toBe(1000);
  });
});

describe('guests', () => {
  const invite = async () => {
    await store.updateSettings(db(), { publicUrl: 'https://v.example' });
    await db()
      .insert(platformAccounts)
      .values({
        platform: 'twitch',
        role: 'streamer',
        username: 'host',
        oauthClientId: encryptSecret('id'),
        oauthClientSecret: encryptSecret('secret'),
      });
    const guest = await guests.startSession(db(), { login: 'Friend', playerName: 'Alex' });
    const { url } = await guests.createInvite(db(), guest.id, 1);
    return { guest, token: url.split('/').pop() as string };
  };
  const from = (guestId: number, over: Partial<StreamEvent>) =>
    event({ channel: { kind: 'guest', guestId, login: 'friend' }, ...over });
  const guestAsks = (id: number, ...args: string[]) =>
    from(id, { type: 'chat.command', data: { command: 'effect', args } });

  it('chat can ask, is answered in its own chat, and can hit the guest', async () => {
    const guest = await guests.startSession(db(), { login: 'friend', playerName: 'Alex' });
    await store.updateSettings(db(), { target: 'both' });
    const e = running();
    await e.onEvent(guestAsks(guest.id, 'friend', 'fox'));
    await status('done');
    expect(ops[0].commands?.map((c) => c.run.split(' ')[2])).toEqual(['Steve', 'Alex']);
    await vi.waitFor(() => expect(guestChat.map((c) => c.guestId)).toEqual([guest.id]));
    expect(chat).toEqual([]);
    const totals = await store.chatTotals(db(), new Date(0));
    expect(totals).toMatchObject([{ guestId: guest.id, effects: 1, points: 100 }]);
  });

  it('can be kept from single effects', async () => {
    const guest = await guests.startSession(db(), { login: 'friend' });
    await db().update(gameEffects).set({ guestAllowed: false }).where(eq(gameEffects.key, 'mob'));
    await running().onEvent(guestAsks(guest.id, 'mob'));
    await vi.waitFor(() => expect(guestChat[0]?.message).toContain('no effect with that name'));
    expect(await rows()).toEqual([]);
  });

  it('events change nothing else: no points, no level, no block, no request', async () => {
    const guest = await guests.startSession(db(), { login: 'friend' });
    const e = running();
    await e.kick();
    for (const type of ['ban', 'subscribe', 'subscribe.gift', 'redeem', 'chat.message'] as const) {
      const data = { text: 'hello', userLevel: 'moderator', redemptionId: type, total: 5 };
      await e.onEvent(from(guest.id, { type, data }));
    }
    expect(await rows()).toEqual([]);
    expect(await ledger()).toEqual([]);
    expect(await store.listBlocks(db())).toEqual([]);
    expect(await e.knownLevel(ann)).toBe('everyone');
  });

  it('signs in with a link that works once, for the right account only', async () => {
    const { guest, token } = await invite();
    expect(await guests.readInvite(db(), token, 'state-state-state')).toMatchObject({
      host: 'host',
      login: 'friend',
    });
    twitchLogin = 'somebody_else';
    await expect(guests.acceptInvite(db(), token, 'c')).rejects.toThrow('signed in as');
    expect(twitchCalls).toContain('POST /oauth2/revoke');
    twitchLogin = 'friend';
    const results = await Promise.allSettled([
      guests.acceptInvite(db(), token, 'c'),
      guests.acceptInvite(db(), token, 'c'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await guests.readInvite(db(), token, 'state-state-state')).toBeNull();
    const [row] = await db().select().from(guestChannels).where(eq(guestChannels.id, guest.id));
    expect(row.accessToken).not.toContain('access-1');
    expect(JSON.stringify(guests.guestView(row))).not.toContain('oken');
  });

  it('does not accept an invite that expired or was replaced', async () => {
    const { guest, token } = await invite();
    const { url } = await guests.createInvite(db(), guest.id, 1);
    await expect(guests.acceptInvite(db(), token, 'c')).rejects.toThrow('expired');
    await db()
      .update(guestChannels)
      .set({ inviteExpiresAt: new Date(Date.now() - 1) });
    const newer = url.split('/').pop() as string;
    await expect(guests.acceptInvite(db(), newer, 'c')).rejects.toThrow('expired');
  });

  it('leave nothing behind when they stop: undone, given back, revoked, deleted', async () => {
    const { guest, token } = await invite();
    const manage = await guests.acceptInvite(db(), token, 'c');
    const e = running();
    await e.onEvent(guestAsks(guest.id, 'speed'));
    await status('running');
    const own = await guests.guestByManageToken(db(), manage);
    twitchCalls = [];
    await e.endGuest(own?.id ?? 0, true);
    await vi.waitFor(
      async () => expect(await db().select().from(guestChannels)).toEqual([]),
      10_000,
    );
    expect(twitchCalls).toEqual(['POST /oauth2/revoke']);
    expect(ops.map((o) => o.phase)).toEqual(['apply', 'undo']);
    expect(await rows()).toEqual([]);
    expect(await balance()).toBe(1000);
    await e.onEvent(guestAsks(guest.id, 'mob'));
    expect(await rows()).toEqual([]);
  });

  it('answers one event once, also when it is delivered again later', async () => {
    const guest = await guests.startSession(db(), { login: 'friend' });
    const e = running();
    const menu = guestAsks(guest.id); // no name: the reply is the menu, and nothing is stored
    await e.onEvent(menu);
    await vi.waitFor(() => expect(guestChat).toHaveLength(1));
    // Past the pause between two answers to one viewer.
    await redis.del(...(await redis.keys('streamtool:game-effects:answered:*')));
    await e.onEvent(menu);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(guestChat).toHaveLength(1);
  });

  it('gets few answers, and none while effects are off', async () => {
    const guest = await guests.startSession(db(), { login: 'friend' });
    const e = running();
    const asks = (userId: string) =>
      e.onEvent({
        ...guestAsks(guest.id, 'nonsense'),
        source: { userId, username: userId, displayName: userId },
      });
    for (let i = 0; i < 5; i++) await asks('same');
    await vi.waitFor(() => expect(guestChat).toHaveLength(1));
    for (let i = 0; i < 20; i++) await asks(`viewer${i}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(guestChat).toHaveLength(6);
    await redis.flushall();
    guestChat = [];
    await store.updateSettings(db(), { enabled: false });
    await asks('later');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(guestChat).toEqual([]);
  });

  it('are deleted when they stop being a regular outside a session', async () => {
    const guest = await guests.startSession(db(), { login: 'friend', regular: true });
    await guests.endSession(db(), guest.id, false);
    expect(await guests.listGuests(db())).toHaveLength(1);
    await guests.updateGuest(db(), guest.id, { regular: false });
    await engine().kick();
    expect(await guests.listGuests(db())).toEqual([]);
  });

  it('leave no events behind in Valkey', async () => {
    const guest = await guests.startSession(db(), { login: 'friend' });
    const other = await guests.startSession(db(), { login: 'other' });
    const { publishEvent, GUEST_EVENTS_STREAM } = await import('@streamtool/shared');
    for (const { id } of [guest, other, guest]) await publishEvent(redis, guestAsks(id, 'x'));
    const e = engine();
    await e.endGuest(guest.id, true);
    await vi.waitFor(async () => {
      await e.kick();
      expect((await guests.listGuests(db())).map((g) => g.login)).toEqual(['other']);
    });
    const left = JSON.stringify(await redis.xrange(GUEST_EVENTS_STREAM, '-', '+'));
    expect(left).toContain(`\\"guestId\\":${other.id}`);
    expect(left).not.toContain(`\\"guestId\\":${guest.id}`);
  });

  it('need a possible player name when they are saved', async () => {
    const start = (playerName: string) =>
      guests.startSession(db(), { login: 'friend', playerName });
    await expect(start('@a')).rejects.toThrow('Player name');
    const guest = await start('Alex_1');
    await expect(guests.updateGuest(db(), guest.id, { playerName: 'a b' })).rejects.toThrow(
      '3 to 16',
    );
  });

  it('end with the stream; a regular stays saved but is not listened to', async () => {
    const once = await guests.startSession(db(), { login: 'once' });
    const regular = await guests.startSession(db(), { login: 'regular', regular: true });
    const e = engine();
    await e.kick();
    const ended = async (minutesAgo: number) =>
      db()
        .update(streamSessions)
        .set({ endedAt: new Date(Date.now() - minutesAgo * 60_000) });
    await ended(2);
    await e.kick();
    expect(await guests.activeGuests(db())).toHaveLength(2);
    await ended(11);
    await e.kick();
    await e.kick();
    const left = await guests.listGuests(db());
    expect(left.map((g) => [g.login, g.active])).toEqual([['regular', false]]);
    await e.onEvent(guestAsks(regular.id, 'mob'));
    await e.onEvent(guestAsks(once.id, 'mob'));
    expect(await rows()).toEqual([]);
  });
});

it('shows checked names only', async () => {
  const { createAutomodRule } = await import('../src/repo/automod.js');
  await createAutomodRule(db(), { name: 'w', ruleType: 'word', pattern: 'badword' });
  const e = engine();
  await ask(e, 'mob', { ...ann, displayName: 'xX_Bad_Word_Xx' });
  expect((await rows())[0].shownName).toBe('A viewer');
});
