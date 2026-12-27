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
import { eq } from 'drizzle-orm';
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
async function startCore() {
  const deps: ExecutorDeps = { db: db(), publisher: redis, runs: new RunStore(db()) };
  await deps.runs?.recover();
  deps.runs?.startQueueWorker((row) => runQueued(row, deps));
  const effectsEngine = new GameEffects(db(), redis, { tickMs: 50, pickUpMs: 60_000 });
  effectsEngine.start();
  const handle = createInboundHandler({
    deps,
    twitchTools: createTwitchTools({ db: db(), publisher: redis }),
    effectsEngine,
    eventLimiter: new ConcurrencyLimiter(32),
  });
  const reader = await startReader(CORE, handle);
  stops.push(
    () => deps.runs?.stop(),
    () => effectsEngine.stop(),
  );
  return { ...reader, deps };
}

async function startReader(
  groupName: string,
  onEvent: (event: StreamEvent, parts: EventParts) => Promise<void>,
) {
  const client = redis.duplicate();
  const group = consumeEventsGroup({
    redis: client,
    groupName,
    consumerName: randomUUID(),
    onEvent,
    logger,
    ...quick,
  });
  await groupExists(groupName);
  let dead = false;
  stops.push(async () => {
    group.stop();
    if (dead) return;
    await group.done;
    client.disconnect();
  });
  /** The process is gone: it acks nothing and keeps nothing claimed. */
  const die = () => {
    dead = true;
    client.disconnect();
    group.done.catch(() => {});
  };
  return { die };
}

const groupNames = async () => {
  const groups = (await redis.xinfo('GROUPS', STREAM_EVENTS_STREAM).catch(() => [])) as string[][];
  return groups.map((g) => g[1]);
};
const groupExists = (name: string) =>
  vi.waitFor(async () => expect(await groupNames()).toContain(name));

async function send(type: string, data: Record<string, unknown> = {}, platform = 'twitch') {
  const event = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform,
    type,
    source: { userId: 'v1', username: 'vee', displayName: 'Vee' },
    data,
  };
  await redis.xadd(STREAM_EVENTS_STREAM, '*', 'data', JSON.stringify(event));
  return event;
}

/** Every reader has finished with every event. */
const settled = () =>
  vi.waitFor(
    async () => {
      for (const group of await groupNames()) {
        const [pending] = (await redis.xpending(STREAM_EVENTS_STREAM, group)) as [number];
        expect([group, pending]).toEqual([group, 0]);
      }
    },
    { timeout: 20_000, interval: 100 },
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

it('a retried old event does not undo a newer one', async () => {
  await startCore();
  const early = await send('stream.category_change', { categoryName: 'Old' });
  await settled();
  await send('stream.category_change', { categoryName: 'New' });
  await settled();
  // The old one again, as a delivery that had failed.
  const [[entry]] = await redis.xrange(STREAM_EVENTS_STREAM, '-', '+', 'COUNT', 1);
  await redis.set(
    `streamtool:events:seen:${CORE}:${early.id}`,
    JSON.stringify({ entry, running: false, done: [], dead: {} }),
  );
  await redis.xclaim(STREAM_EVENTS_STREAM, CORE, 'gone', 0, entry, 'IDLE', 60_000, 'FORCE');
  await settled();
  const [row] = await db().select().from(variables).where(eq(variables.key, 'current_game'));
  expect(row.value).toBe('New');
}, 60_000);
