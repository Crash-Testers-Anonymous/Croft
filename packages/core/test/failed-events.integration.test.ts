/**
 * What a failure does to an event (docs/redis-streams-migration.md section 4), with the real
 * handlers of core, overlays and integrations on real Postgres and Valkey: nothing is lost, and
 * nothing is shown, posted or paid twice.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  actionRuns,
  actionSteps,
  actions,
  activeViewers,
  adBreaks,
  chatRecent,
  chatRemoved,
  events,
  gameEffectRequests,
  gameEffects as gameEffectsTable,
  goLivePosts,
  integrations,
  loyaltyLedger,
  streamSessions,
  supportEvents,
  tipCupTotals,
  triggers,
  variables,
} from '@streamtool/db';
import {
  COMMANDS_CHANNEL,
  consumeEventsGroup,
  EVENTS_DLQ_STREAM,
  type EventParts,
  encryptSecret,
  type OutboundCommand,
  STREAM_EVENTS_STREAM,
  type StreamEvent,
} from '@streamtool/shared';
import { eq, isNull } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { ConcurrencyLimiter } from '../src/concurrency.js';
import { RunStore } from '../src/engine/runs.js';
import { type ExecutorDeps, runQueued } from '../src/executor.js';
import { GameEffects } from '../src/game-effects/engine.js';
import * as store from '../src/game-effects/store.js';
import { createInboundHandler } from '../src/inbound.js';
import { registerBuiltinSteps } from '../src/plugins/builtin.js';
import { registerDispatchSteps } from '../src/plugins/dispatch.js';
import { registerActionStep } from '../src/plugins/registry.js';
import { invalidateActionCache } from '../src/repo/actions.js';
import { StorageQueue } from '../src/storage-queue.js';
import { createTwitchTools } from '../src/twitch-tools/index.js';
import { flushAll, startWriteBatcher } from '../src/write-batcher.js';

const posted = vi.fn();
vi.mock('@streamtool/shared/net-guard', async (original) => ({
  ...(await original<object>()),
  guardedFetch: async (...args: unknown[]) => {
    posted(...args);
    return new Response('{"id":"1"}');
  },
}));
// The services are built separately from core, so no normal imports.
const from = (path: string) => import(new URL(`../../${path}`, import.meta.url).href);

const CORE = 'core-consumers';
const quick = { blockMs: 20, claimIdleMs: 400, claimIntervalMs: 100, maxDeliveries: 30 };
/** What the services really use: 5 s block, 30 s idle, 10 s between passes, 5 deliveries. */
const defaults = {};
const logger = { info() {}, warn() {}, error() {} } as never;
const db = () => t.db;

let t: TestDatabase;
let postgres: Client;
let valkey: StartedTestContainer;
let redis: Redis;
let listener: Redis;
let server: Server;
let alertBox: WebSocket;
let batcher: NodeJS.Timeout;
let commands: OutboundCommand[] = [];
let alerts: string[] = [];
let stops: (() => unknown)[] = [];
let duringStep: () => Promise<unknown> = async () => {};

beforeAll(async () => {
  process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
  [t, valkey] = await Promise.all([
    startTestDatabase(),
    new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
  ]);
  const url = new URL(t.db.$client.options.connectionString as string);
  url.pathname = '/postgres';
  postgres = new Client({ connectionString: url.href });
  await postgres.connect();

  process.env.REDIS_URL = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
  redis = new Redis(process.env.REDIS_URL);
  listener = redis.duplicate();
  await listener.subscribe(COMMANDS_CHANNEL);
  listener.on('message', (_channel, raw) => commands.push(JSON.parse(raw)));

  registerDispatchSteps(redis);
  registerBuiltinSteps({ db: db(), publisher: redis, wsBroadcast: () => {} });
  registerActionStep(
    { name: 'test.during', type: 'action-step', version: '1', entry: 'test' },
    {
      type: 'test.during',
      schema: {},
      execute: async () => {
        await duringStep();
        return { ok: true };
      },
    },
  );
  batcher = startWriteBatcher(db());

  // An overlay page with the alert box open.
  const { createOverlayWsServer } = await from('overlays/src/ws-server.ts');
  server = createServer();
  createOverlayWsServer(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  alertBox = new WebSocket(`ws://127.0.0.1:${port}/overlays/alert-box/ws`);
  alertBox.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (message.kind === 'event') alerts.push(message.event.type);
  });
  await new Promise((done) => alertBox.on('open', done));
}, 180_000);

afterAll(async () => {
  clearInterval(batcher);
  alertBox?.terminate();
  server?.close();
  redis?.disconnect();
  listener?.disconnect();
  await postgres?.end();
  await Promise.all([t?.stop(), valkey?.stop()]);
});

beforeEach(async () => {
  await t.reset();
  await redis.flushall();
  invalidateActionCache();
  commands = [];
  alerts = [];
  stops = [];
  posted.mockClear();
  duringStep = async () => {};
});
afterEach(async () => {
  await databaseBack();
  await Promise.all(stops.map((stop) => stop()));
});

const databaseAway = async () => {
  await postgres.query('ALTER DATABASE test ALLOW_CONNECTIONS false');
  await postgres.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'test'",
  );
};
const databaseBack = () => postgres.query('ALTER DATABASE test ALLOW_CONNECTIONS true');

/** One core process: its run history, queue worker, game effects and reader. */
async function startCore(timing: object = quick) {
  const deps: ExecutorDeps = { db: db(), publisher: redis, runs: new RunStore(db()) };
  await deps.runs?.recover();
  deps.runs?.startQueueWorker((row) => runQueued(row, deps));
  const effectsEngine = new GameEffects(db(), redis, { tickMs: 50, pickUpMs: 60_000 });
  effectsEngine.start();
  const twitchTools = createTwitchTools({ db: db(), publisher: redis });
  const handle = createInboundHandler({
    deps,
    twitchTools,
    effectsEngine,
    eventLimiter: new ConcurrencyLimiter(32),
    storage: new StorageQueue(),
  });
  const reader = await startReader(CORE, handle, timing);
  stops.push(
    () => deps.runs?.stop(),
    () => effectsEngine.stop(),
  );
  return { ...reader, deps, twitchTools };
}

async function startReader(
  groupName: string,
  onEvent: (event: StreamEvent, parts: EventParts) => Promise<void>,
  timing: object = quick,
) {
  const client = redis.duplicate();
  const group = consumeEventsGroup({
    redis: client,
    groupName,
    consumerName: randomUUID(),
    onEvent,
    logger,
    ...timing,
  });
  await groupExists(groupName);
  let dead = false;
  const stop = async () => {
    group.stop();
    if (dead) return;
    dead = true;
    await group.done;
    client.disconnect();
  };
  stops.push(stop);
  /** The process is gone: it acks nothing and keeps nothing claimed. */
  const die = () => {
    dead = true;
    client.disconnect();
    group.done.catch(() => {});
  };
  return { die, stop };
}

const groupNames = async () => {
  const groups = (await redis.xinfo('GROUPS', STREAM_EVENTS_STREAM).catch(() => [])) as string[][];
  return groups.map((g) => g[1]);
};
const groupExists = (name: string) =>
  vi.waitFor(async () => expect(await groupNames()).toContain(name));

async function send(
  type: string,
  data: Record<string, unknown> = {},
  platform = 'twitch',
  ageSeconds = 0,
) {
  const event = {
    id: randomUUID(),
    timestamp: new Date(Date.now() - ageSeconds * 1000).toISOString(),
    platform,
    type,
    source: { userId: 'v1', username: 'vee', displayName: 'Vee' },
    data,
  };
  await redis.xadd(STREAM_EVENTS_STREAM, '*', 'data', JSON.stringify(event));
  return event;
}

/** An event that another process was given and never finished. `marker` is how that one left it. */
async function sendLate(
  ageSeconds: number,
  type: string,
  data: Record<string, unknown> = {},
  marker: object | null = { running: false },
  platform = 'twitch',
) {
  await redis.xgroup('CREATE', STREAM_EVENTS_STREAM, CORE, '$', 'MKSTREAM').catch(() => {});
  const event = await send(type, data, platform, ageSeconds);
  const read = (await redis.xreadgroup(
    'GROUP',
    CORE,
    'gone',
    'STREAMS',
    STREAM_EVENTS_STREAM,
    '>',
  )) as [string, [string, string[]][]][];
  const entry = read[0][1][0][0];
  if (marker) {
    await redis.set(
      `streamtool:events:seen:${CORE}:${event.id}`,
      JSON.stringify({ entry, done: [], dead: {}, ...marker }),
    );
  }
  await redis.xclaim(STREAM_EVENTS_STREAM, CORE, 'gone', 0, entry, 'IDLE', 60_000);
  return event;
}

/** Every reader has finished with every event. */
const settled = (timeout = 20_000) =>
  vi.waitFor(
    async () => {
      for (const group of await groupNames()) {
        const [pending] = (await redis.xpending(STREAM_EVENTS_STREAM, group)) as [number];
        expect([group, pending]).toEqual([group, 0]);
      }
    },
    { timeout, interval: 100 },
  );

const deadLetters = async () =>
  (await redis.xrange(EVENTS_DLQ_STREAM, '-', '+')).map(([, f]) => f[f.indexOf('lastError') + 1]);

async function addAction(
  name: string,
  condition: Record<string, unknown>,
  steps: [string, Record<string, unknown>?][],
  cooldownMs = 0,
) {
  const [action] = await db().insert(actions).values({ name, enabled: true }).returning();
  await db()
    .insert(triggers)
    .values({
      actionId: action.id,
      triggerType: 'event',
      conditionTree: { kind: 'clause', clause: condition },
      cooldownMs,
    } as never);
  await db()
    .insert(actionSteps)
    .values(
      steps.map(([stepType, params], position) => ({
        actionId: action.id,
        position,
        stepType,
        params: params ?? {},
      })) as never,
    );
  invalidateActionCache();
  return action.id;
}
const command = (pattern: string) => ({ kind: 'keyword', field: 'command', pattern });
const typed = (name: string) =>
  send('chat.command', { command: name, args: [], rawText: `!${name}`, messageId: randomUUID() });
const said = (text: string) => commands.filter((c) => c.payload.message === text);
const runs = () => db().select().from(actionRuns).orderBy(actionRuns.id);
const ledger = async () => (await db().select().from(loyaltyLedger)).map((l) => l.delta);

it('a database outage of a few seconds loses nothing and repeats nothing', async () => {
  const { handleEvent } = await from('overlays/src/events.ts');
  const { startSupportTracker } = await from('overlays/src/support-tracker.ts');
  const { startSocial } = await from('integrations/src/social/runtime.ts');

  await addAction(
    'reward',
    command('reward'),
    [
      ['chat.send', { message: 'well done' }],
      ['points.add', { amount: 50 }],
    ],
    60_000, // its own cooldown must not stop the retry
  );
  await addAction('sub alert', { kind: 'eventType', values: ['subscribe'] }, [
    ['overlay.trigger', { overlay: 'alert-box', type: 'sub.show' }],
  ]);
  const queued = await addAction('queued', command('queued'), [['points.add', { amount: 7 }]]);

  await db()
    .insert(integrations)
    .values([
      {
        name: 'mastodon',
        enabled: true,
        config: {
          instanceUrl: 'social.example',
          accessToken: encryptSecret('t'),
          delaySeconds: 0,
        },
      },
      {
        name: 'dashboard-settings',
        enabled: true,
        config: { chatLoggingEnabled: true, eventLoggingEnabled: true },
      },
    ]);
  await store.addGame(db(), { packId: 'minecraft', playerName: 'Steve' });
  await store.updateSettings(db(), { enabled: true });
  await db().update(gameEffectsTable).set({ priceBits: 100, cooldownSeconds: 0 });

  // Live on Kick already, so effects are open; Twitch comes online while the database is away.
  await db().insert(streamSessions).values({ platform: 'kick' });

  const { deps } = await startCore();
  await deps.runs?.setQueue(queued, 'alerts');
  await startReader('overlays-consumers', (event, parts) => handleEvent(db(), event, parts));
  const support = startSupportTracker(db(), quick);
  const stopSocial = startSocial(db(), [], quick);
  stops.push(() => support.stop().then(() => support.redis.disconnect()), stopSocial);
  await groupExists('overlays-support');
  await groupExists('integrations-consumers');

  // Everything that is cached is cached, as on a running system.
  await typed('nothing');
  await settled();

  await databaseAway();
  await send('stream.online', { title: 'x' });
  await send('subscribe', { tier: '1000', eventId: 'sub-1' });
  await send('donation', { amount: 5, donationId: 'tip-1' }, 'kofi');
  await typed('reward');
  await typed('queued');
  await send('chat.message', { text: 'mob witch', bits: 100, messageId: 'bits-1' });
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect(said('well done')).toHaveLength(0); // not half done either
  await databaseBack();
  await settled();
  await flushAll();
  await vi.waitFor(() => expect(posted).toHaveBeenCalled(), { timeout: 15_000 });
  await vi.waitFor(async () => expect((await ledger()).sort()).toEqual([50, 7]), {
    timeout: 10_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 1_500)); // time for anything to come twice

  expect(said('well done')).toHaveLength(1);
  expect((await ledger()).sort()).toEqual([50, 7]);
  expect(commands.filter((c) => c.payload.type === 'sub.show')).toHaveLength(1);
  expect(alerts.filter((type) => type === 'subscribe')).toHaveLength(1);
  expect(alerts.filter((type) => type === 'donation')).toHaveLength(1);
  expect(await db().select().from(supportEvents)).toHaveLength(2);
  const [cup] = await db().select().from(tipCupTotals);
  expect(cup.totalUnits).toBeCloseTo(4.99 + 5);
  expect(await db().select().from(gameEffectRequests)).toHaveLength(1);
  expect(await db().select().from(streamSessions)).toHaveLength(2);
  const logged = (await db().select().from(events)).map((e) => e.type).sort();
  expect(logged.filter((type) => type === 'subscribe' || type === 'donation')).toEqual([
    'donation',
    'subscribe',
  ]);
  expect(await db().select().from(goLivePosts)).toHaveLength(1);
  expect(posted.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  expect((await runs()).map((r) => [r.actionName, r.status]).sort()).toEqual([
    ['queued', 'ok'],
    ['reward', 'ok'],
    ['sub alert', 'ok'],
  ]);
  expect(await deadLetters()).toEqual([]);
}, 90_000);

it('an action that stops half way is not run again, and shows in both places', async () => {
  const id = await addAction('half', command('half'), [
    ['chat.send', { message: 'step one' }],
    ['test.during'],
    ['points.add', { amount: 50 }],
  ]);
  await addAction('other', command('half'), [['chat.send', { message: 'other action' }]]);
  duringStep = databaseAway;
  await startCore();
  await typed('half');
  await vi.waitFor(() => expect(said('step one')).toHaveLength(1), { timeout: 5_000 });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await databaseBack();
  await settled();
  await vi.waitFor(() => expect(said('other action')).toHaveLength(1), { timeout: 5_000 });

  expect(said('step one')).toHaveLength(1);
  expect(await ledger()).toEqual([]);
  expect(await deadLetters()).toEqual([expect.stringContaining(`action:${id}: `)]);
  await vi.waitFor(
    async () =>
      expect((await runs()).map((r) => [r.actionName, r.status]).sort()).toEqual([
        ['half', 'failed'],
        ['other', 'ok'],
      ]),
    { timeout: 10_000 },
  );
}, 60_000);

it('an action cut off by a crash is not run again by the next process', async () => {
  const id = await addAction('cut', command('cut'), [
    ['chat.send', { message: 'before the crash' }],
    ['test.during'],
    ['points.add', { amount: 50 }],
  ]);
  duringStep = () => new Promise(() => {});
  const first = await startCore();
  await typed('cut');
  await vi.waitFor(() => expect(said('before the crash')).toHaveLength(1), { timeout: 5_000 });
  first.die();

  await startCore();
  await settled();
  expect(said('before the crash')).toHaveLength(1);
  expect(await ledger()).toEqual([]);
  expect(await deadLetters()).toEqual([expect.stringContaining(`action:${id}: `)]);
  expect((await runs()).map((r) => [r.actionName, r.status])).toEqual([['cut', 'interrupted']]);
}, 60_000);

it('with the real timings: a short outage delays a command, once', async () => {
  await addAction('reward', command('reward'), [
    ['chat.send', { message: 'well done' }],
    ['points.add', { amount: 50 }],
  ]);
  await startCore(defaults);
  await typed('nothing');
  await settled();
  await databaseAway();
  const at = Date.now();
  await typed('reward');
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  await databaseBack();
  await settled(60_000);
  expect(Date.now() - at).toBeLessThan(60_000); // in time for the age limit
  expect(said('well done')).toHaveLength(1);
  expect(await ledger()).toEqual([50]);
  expect(await deadLetters()).toEqual([]);
}, 90_000);

it('with the real timings: a crash, then a delivery that fails early, then a good one', async () => {
  const id = await addAction('cut', command('cut'), [
    ['chat.send', { message: 'before the crash' }],
    ['points.add', { amount: 50 }],
    ['test.during'],
  ]);
  duringStep = () => new Promise(() => {});
  const first = await startCore(defaults);
  const { id: eventId } = await typed('cut');
  await vi.waitFor(async () => expect(await ledger()).toEqual([50]), { timeout: 5_000 });
  first.die();

  duringStep = async () => {};
  await startCore(defaults);
  invalidateActionCache(); // a new process knows no actions yet, and cannot load them
  await databaseAway();
  const marker = async () =>
    JSON.parse((await redis.get(`streamtool:events:seen:${CORE}:${eventId}`)) ?? '{}');
  await vi.waitFor(async () => expect((await marker()).running).toBe(false), {
    timeout: 60_000,
    interval: 200,
  });
  await databaseBack();
  await settled(60_000);
  expect(said('before the crash')).toHaveLength(1);
  expect(await ledger()).toEqual([50]);
  expect(await deadLetters()).toEqual([expect.stringContaining(`action:${id}: `)]);
  expect((await runs()).map((r) => [r.actionName, r.status])).toEqual([['cut', 'interrupted']]);
}, 150_000);

it('chat lines that cannot be stored do not hold up a command', async () => {
  await db()
    .insert(integrations)
    .values({ name: 'dashboard-settings', enabled: true, config: { chatLoggingEnabled: true } });
  await addAction('ping', command('ping'), [['chat.send', { message: 'pong' }]]);
  await startCore();
  const lock = new Client({ connectionString: db().$client.options.connectionString });
  await lock.connect();
  await lock.query('BEGIN; LOCK TABLE chat_recent, chat_messages IN EXCLUSIVE MODE'); // no writes
  try {
    for (let i = 0; i < 300; i++) {
      await send('chat.message', { text: `line number ${i}`, messageId: `m${i}` });
    }
    await typed('ping');
    await vi.waitFor(() => expect(said('pong')).toHaveLength(1), { timeout: 5_000 });
    await settled();
  } finally {
    await lock.query('ROLLBACK');
    await lock.end();
  }
  // The newest ones are stored after all.
  await vi.waitFor(async () => expect(await db().select().from(chatRecent)).toHaveLength(200), {
    timeout: 5_000,
  });
}, 60_000);

it('an event that was handed out but never started is handled normally', async () => {
  await addAction('hello', command('hello'), [['chat.send', { message: 'hi there' }]]);
  await sendLate(40, 'chat.command', { command: 'hello', args: [], messageId: 'x' }, null);
  await startCore();
  await vi.waitFor(() => expect(said('hi there')).toHaveLength(1), { timeout: 5_000 });
  await settled();
  expect(await deadLetters()).toEqual([]);
}, 60_000);

it('does not start an action any more when the moment has passed, and says why', async () => {
  const at = (seconds: number) => new Date(Date.now() - seconds * 1000);
  await addAction('late', command('late'), [['chat.send', { message: 'too late' }]]);
  await addAction('live', { kind: 'eventType', values: ['stream.online'] }, [
    ['chat.send', { message: 'we are live' }],
  ]);
  await addAction('ad', { kind: 'eventType', values: ['ad.begin'] }, [
    ['chat.send', { message: 'ad scene' }],
  ]);
  await addAction('removed', command('removed'), [['chat.send', { message: 'said it' }]]);
  await db()
    .insert(streamSessions)
    .values({ platform: 'twitch', startedAt: at(50), lastSeenAt: at(20), endedAt: at(20) });
  await db()
    .insert(chatRemoved)
    .values({ platform: 'twitch', kind: 'message', ref: 'bad', removedAt: at(10) });
  await sendLate(90, 'chat.command', { command: 'late', args: [], messageId: 'l' });
  await sendLate(45, 'stream.online', {});
  await sendLate(45, 'ad.begin', { durationSeconds: 30 });
  await sendLate(20, 'chat.command', { command: 'removed', args: [], messageId: 'bad' });
  await startCore();
  await settled();
  expect(commands.filter((c) => c.type === 'chat.send')).toEqual([]);
  expect((await runs()).map((r) => [r.actionName, r.status, r.note]).sort()).toEqual([
    ['ad', 'skipped', 'not started: the ad break is over'],
    ['late', 'skipped', expect.stringMatching(/^not started: 9\d s after the event is too late$/)],
    ['live', 'skipped', 'not started: the stream went online or offline again'],
    ['removed', 'skipped', 'not started: the message was removed from chat'],
  ]);
  expect(await deadLetters()).toHaveLength(4);
  const open = await db().select().from(streamSessions).where(isNull(streamSessions.endedAt));
  expect(open).toEqual([]);
}, 60_000);

it('runs an action whose history cannot be written', async () => {
  await addAction('plain', command('plain'), [['chat.send', { message: 'still here' }]]);
  await startCore();
  await db().execute('ALTER TABLE action_runs RENAME TO away');
  try {
    await typed('plain');
    await vi.waitFor(() => expect(said('still here')).toHaveLength(1), { timeout: 5_000 });
    await settled();
  } finally {
    await db().execute('ALTER TABLE away RENAME TO action_runs');
  }
  expect(await deadLetters()).toEqual([]);
}, 60_000);

it('a late event does not undo a newer one, also after a restart', async () => {
  const at = (seconds: number) => new Date(Date.now() - seconds * 1000);
  // All that is left of the newer events is in the database.
  await db()
    .insert(variables)
    .values([
      { scope: 'global', key: 'current_game', value: 'New', updatedAt: at(10) },
      { scope: 'global', key: 'current_game:twitch', value: 'New', updatedAt: at(10) },
    ]);
  await db()
    .insert(streamSessions)
    .values({ platform: 'twitch', startedAt: at(10) });
  await db()
    .insert(activeViewers)
    .values({ platform: 'twitch', userId: 'v1', username: 'vee', lastSeenAt: at(10) });
  await sendLate(40, 'stream.category_change', { categoryName: 'Old' });
  await sendLate(40, 'stream.offline', {});
  await sendLate(40, 'viewer.leave', {});
  await startCore();
  await settled();
  const [game] = await db().select().from(variables).where(eq(variables.key, 'current_game'));
  expect(game.value).toBe('New');
  expect((await db().select().from(streamSessions))[0].endedAt).toBeNull();
  expect(await db().select().from(activeViewers)).toHaveLength(1);

  await send('viewer.leave');
  await settled();
  expect(await db().select().from(activeViewers)).toHaveLength(0);
}, 60_000);

const session = async (platform = 'twitch') =>
  (await db().select().from(streamSessions).orderBy(streamSessions.id)).filter(
    (row) => row.platform === platform,
  );
const isLive = async (platform = 'twitch') =>
  (await session(platform)).some((row) => row.endedAt === null);

it('a late offline does not end a stream that came back in the same session', async () => {
  const past = (seconds: number) => new Date(Date.now() - seconds * 1000);
  await db()
    .insert(streamSessions)
    .values({ platform: 'twitch', startedAt: past(3600) });
  await db()
    .insert(streamSessions)
    .values({ platform: 'kick', startedAt: past(3600) });
  // Twitch is back before the retries are due, with its session still open.
  const core = await startCore();
  await send('stream.online', {}, 'twitch', 20);
  await settled();
  await core.stop();
  await sendLate(40, 'stream.offline');
  await sendLate(40, 'stream.offline', {}, undefined, 'kick'); // this one really ended
  await startCore();
  await settled();
  expect(await isLive()).toBe(true);
  expect(await session()).toHaveLength(1);
  expect(await isLive('kick')).toBe(false);
}, 60_000);

it.each([
  ['with', { startedAt: new Date(Date.now() - 45_000).toISOString() }],
  ['without', {}],
])(
  'online and offline that both come late end offline, %s a start time',
  async (_with, data) => {
    await sendLate(40, 'stream.online', data);
    await sendLate(20, 'stream.offline');
    await startCore();
    await settled();
    const [row] = await session();
    expect(row.endedAt).not.toBeNull();
    // The session has the events' own times.
    expect(Number(row.endedAt) - Number(row.startedAt)).toBeGreaterThan(19_000);
    expect(Number(row.endedAt) - Number(row.startedAt)).toBeLessThan(21_000);
  },
  60_000,
);

it('a late online does not start a stream that has ended without a session', async () => {
  const core = await startCore();
  await send('stream.offline', {}, 'twitch', 20);
  await settled();
  await core.stop();
  await sendLate(40, 'stream.online');
  await startCore();
  await settled();
  expect(await isLive()).toBe(false);
}, 60_000);

it('offline, online and online again in time order leave one running session', async () => {
  await startCore();
  await send('stream.online', {}, 'twitch', 50);
  await settled();
  await send('stream.offline', {}, 'twitch', 40);
  await settled();
  expect(await isLive()).toBe(false);
  await send('stream.online', {}, 'twitch', 20);
  await settled();
  await send('stream.online', {}, 'twitch', 10); // a connector that starts again
  await settled();
  expect(await isLive()).toBe(true);
  expect(await session()).toHaveLength(2);
  await send('stream.offline');
  await settled();
  expect(await isLive()).toBe(false);
}, 60_000);

it('tells the end of an ad break that was over before it could be stored', async () => {
  await addAction('begin', { kind: 'eventType', values: ['ad.begin'] }, [
    ['chat.send', { message: 'to the ad scene' }],
  ]);
  await addAction('end', { kind: 'eventType', values: ['ad.end'] }, [
    ['chat.send', { message: 'back to the game' }],
  ]);
  await sendLate(170, 'ad.begin', { durationSeconds: 30 });
  const { twitchTools } = await startCore();
  await settled();
  expect(await db().select().from(adBreaks)).toHaveLength(1);
  await twitchTools.ads.tick();
  await vi.waitFor(() => expect(said('back to the game')).toHaveLength(1), { timeout: 5_000 });
  await settled();
  expect(said('to the ad scene')).toEqual([]);
}, 60_000);

it('still runs the action of a sub after minutes, but not a chat command', async () => {
  await addAction('sub', { kind: 'eventType', values: ['subscribe'] }, [
    ['chat.send', { message: 'thank you' }],
  ]);
  await addAction('cmd', command('cmd'), [['chat.send', { message: 'an answer' }]]);
  await sendLate(300, 'subscribe', { tier: '1000' });
  await sendLate(300, 'chat.command', { command: 'cmd', args: [] });
  await sendLate(700, 'subscribe', { tier: '1000' });
  await startCore();
  await settled();
  expect(said('thank you')).toHaveLength(1);
  expect(said('an answer')).toEqual([]);
}, 60_000);

it('compares the category per platform, and shows the newest of all', async () => {
  const core = await startCore();
  await send('stream.category_change', { categoryName: 'On Kick' }, 'kick', 10);
  await settled();
  await core.stop();
  await sendLate(40, 'stream.category_change', { categoryName: 'On Twitch' });
  await startCore();
  await settled();
  const rows = await db().select().from(variables);
  const value = (key: string) => rows.find((row) => row.key === key)?.value;
  expect(value('current_game:twitch')).toBe('On Twitch');
  expect(value('current_game')).toBe('On Kick');
  expect(await deadLetters()).toEqual([]);
}, 60_000);
