/**
 * The hate raid detector under load (STREAM-76), through the real event reader on real Postgres and
 * Valkey. The load test itself is off by default, because it keeps the machine busy for minutes:
 *
 *   CORE_LOAD_TEST=1 npx vitest run --config vitest.integration.config.ts panic-load
 *
 * "all seeded actions" is the worst install: every action the migrations seed is switched on, and so
 * is what those that run on every chat line depend on (avatars, translation, automod, walk-ons).
 *
 * CORE_LOAD_DB_MS (0) makes every answer of the database that much slower, as over a network.
 * CORE_LOAD_SECONDS (60) and CORE_LOAD_HISTORY (200000 stored chat lines) change its size.
 */
import { randomUUID } from 'node:crypto';
import { type AddressInfo, connect, createServer, type Server } from 'node:net';
import {
  actionSteps,
  actions,
  integrations,
  panicAccounts,
  panics,
  rememberViewers,
  seenViewers,
  triggers,
} from '@streamtool/db';
import { consumeEventsGroup, STREAM_EVENTS_STREAM, type StreamEvent } from '@streamtool/shared';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { clearAllCached } from '../src/cached.js';
import { ConcurrencyLimiter } from '../src/concurrency.js';
import { RunStore } from '../src/engine/runs.js';
import type { ExecutorDeps } from '../src/executor.js';
import { GameEffects } from '../src/game-effects/engine.js';
import { createInboundHandler } from '../src/inbound.js';
import { registerBuiltinSteps } from '../src/plugins/builtin.js';
import { registerDispatchSteps } from '../src/plugins/dispatch.js';
import { registerActionStep } from '../src/plugins/registry.js';
import { invalidateActionCache } from '../src/repo/actions.js';
import { invalidateAutomodRulesCache } from '../src/repo/automod.js';
import { forgetAllAvatars } from '../src/repo/avatars.js';
import { StorageQueue } from '../src/storage-queue.js';
import { createTwitchTools } from '../src/twitch-tools/index.js';
import { writeBlob } from '../src/twitch-tools/settings.js';
import { registerTwitchToolSteps } from '../src/twitch-tools/steps.js';
import { fakeTwitch } from '../src/twitch-tools/test-fakes.js';
import { resetSeenViewers } from '../src/viewer/presence.js';
import { flushAll, startWriteBatcher } from '../src/write-batcher.js';
import { readSeeds, type Seeds, switchEverythingOn } from './seeded-actions.js';

const HATE = 'you are all terrible people';
const DAY = 86_400_000;
const VIEWERS = 5000;
const SECONDS = Number(process.env.CORE_LOAD_SECONDS ?? 60);
const DB_MS = Number(process.env.CORE_LOAD_DB_MS ?? 0);
const HISTORY = Number(process.env.CORE_LOAD_HISTORY ?? 200_000);

let t: TestDatabase;
let valkey: StartedTestContainer;
let redis: Redis;
let batcher: NodeJS.Timeout;
let stop: () => Promise<void> = async () => {};
/** Milliseconds from sending an event to its action's first step, per kind. */
let waits: Record<string, number[]> = {};
/** What the migrations seed, read before the first reset empties the tables. */
let seeds: Seeds = [];

let proxy: Server | undefined;

const db = () => t.db;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** From now on every answer of the database comes `ms` later. */
async function slowDatabase(ms: number): Promise<void> {
  const pool = db().$client;
  const url = new URL(String(pool.options.connectionString));
  const { hostname, port } = url;
  proxy = createServer((client) => {
    const server = connect(Number(port), hostname);
    client.pipe(server);
    server.on('data', (chunk) => setTimeout(() => client.write(chunk), ms));
    server.on('close', () => setTimeout(() => client.destroy(), ms));
    client.on('close', () => server.destroy());
    for (const socket of [client, server]) socket.on('error', () => {});
  });
  await new Promise<void>((done) => proxy?.listen(0, '127.0.0.1', done));
  url.hostname = '127.0.0.1';
  url.port = String((proxy.address() as AddressInfo).port);
  pool.options.connectionString = url.href;
  while (pool.idleCount > 0) (await pool.connect()).release(true); // the direct connections
}

beforeAll(async () => {
  [t, valkey] = await Promise.all([
    startTestDatabase(),
    new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
  ]);
  if (DB_MS > 0) await slowDatabase(DB_MS);
  redis = new Redis(`redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`);
  registerDispatchSteps(redis);
  registerBuiltinSteps({ db: db(), publisher: redis, wsBroadcast: () => {} });
  registerTwitchToolSteps(createTwitchTools({ db: db(), publisher: redis, twitch: fakeTwitch() }));
  seeds = await readSeeds(db());
  registerActionStep(
    { name: 'test.arrived', type: 'action-step', version: '1', entry: 'test' },
    {
      type: 'test.arrived',
      schema: {},
      execute: async ({ event }) => {
        const { probe, sentAt } = event.data as { probe: string; sentAt: number };
        waits[probe]?.push(Date.now() - sentAt);
        return { ok: true };
      },
    },
  );
  batcher = startWriteBatcher(db());
}, 180_000);

afterAll(async () => {
  clearInterval(batcher);
  redis?.disconnect();
  proxy?.close();
  await Promise.all([t?.stop(), valkey?.stop()]);
});

beforeEach(async () => {
  await t.reset();
  await redis.flushall();
  resetSeenViewers();
  invalidateActionCache();
  invalidateAutomodRulesCache();
  clearAllCached();
  forgetAllAvatars();
  waits = {};
});
afterEach(async () => {
  await stop();
  stop = async () => {};
});

/** core's own reader, with the limits it has in production. */
async function startCore(panicSettings: Record<string, unknown>) {
  await writeBlob(db(), 'panic', panicSettings);
  const deps: ExecutorDeps = { db: db(), publisher: redis, runs: new RunStore(db()) };
  const effectsEngine = new GameEffects(db(), redis, { tickMs: 50, pickUpMs: 60_000 });
  effectsEngine.start();
  const storage = new StorageQueue();
  const client = redis.duplicate();
  const group = consumeEventsGroup({
    redis: client,
    groupName: 'core-consumers',
    consumerName: randomUUID(),
    onEvent: createInboundHandler({
      deps,
      twitchTools: createTwitchTools({ db: db(), publisher: redis, twitch: fakeTwitch() }),
      effectsEngine,
      eventLimiter: new ConcurrencyLimiter(32),
      storage,
    }),
    logger: { info() {}, warn() {}, error: console.error } as never,
    blockMs: 1000,
    count: 32,
  });
  await vi.waitFor(async () =>
    expect(await redis.xinfo('GROUPS', STREAM_EVENTS_STREAM)).toHaveLength(1),
  );
  stop = async () => {
    group.stop();
    await group.done;
    client.disconnect();
    await effectsEngine.stop();
    await storage.idle();
    await flushAll();
  };
}

function send(type: string, userId: string, data: Record<string, unknown> = {}) {
  const event = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type,
    source: { userId, username: `login${userId}`, displayName: `Name${userId}` },
    data,
  } as StreamEvent;
  return redis.xadd(STREAM_EVENTS_STREAM, '*', 'data', JSON.stringify(event));
}
const chat = (userId: string, text: string, extra: Record<string, unknown> = {}) =>
  send('chat.message', userId, { text, userLevel: 'everyone', messageId: randomUUID(), ...extra });

/** A line nobody else writes: letters only, because numbers do not count when comparing. */
let line = 0;
const chatter = () =>
  `hello from ${String(line++).replace(/\d/g, (d) => 'abcdefghij'[Number(d)])} of the raid`;

const listed = async () =>
  (await db().select().from(panicAccounts)).map((a) => `${a.userId}:${a.reason}`).sort();
const sorted = (ids: string[]) => [...ids].sort();

/** When panic mode started, on this machine's clock. */
async function startedAt(timeout = 15_000): Promise<number> {
  await vi.waitFor(async () => expect(await db().select().from(panics)).toHaveLength(1), {
    timeout,
    interval: 20,
  });
  return Date.now();
}

describe('finding the wave', () => {
  it('finds 200 bots with the same message inside 3,000 normal lines, and only them', async () => {
    // Long ago: a regular. Never seen by the detector: someone who only has points.
    await rememberViewers(
      db(),
      ['r1', 'r2'].map((userId) => ({
        platform: 'twitch',
        userId,
        username: userId,
        displayName: userId,
      })),
      { at: new Date(Date.now() - DAY) },
    );
    await db().execute(
      sql`INSERT INTO loyalty_points (platform, user_id, username, balance) VALUES ('twitch', 'p1', 'p1', 5)`,
    );
    await startCore({ autoMessages: true, messageThreshold: 10 });
    const bots = Array.from({ length: 200 }, (_, i) => `bot${i}`);
    let crossed = 0;
    for (let i = 0; i < 3000; i++) {
      void chat(`n${i % 1500}`, chatter());
      // Known viewers repeat it as well, before and during the wave.
      if (i === 1000) for (const id of ['r1', 'p1']) void chat(id, HATE);
      if (i === 1000) void chat('s1', HATE, { userLevel: 'subscriber' });
      if (i >= 1200 && i % 5 === 0 && (i - 1200) / 5 < bots.length) {
        void chat(bots[(i - 1200) / 5], HATE);
        if ((i - 1200) / 5 === 9) crossed = Date.now();
      }
      if (i === 1800) {
        void chat('r2', HATE);
        void chat('v1', HATE, { userLevel: 'vip' });
        void chat('m1', HATE, { userLevel: 'moderator' });
        void chat('c1', HATE, { bits: 100 });
      }
      if (i % 10 === 9) await sleep(10);
    }
    await startedAt();
    const [panic] = await db().select().from(panics);
    expect(panic.startedAt.getTime() - crossed).toBeLessThan(2000);
    await vi.waitFor(
      async () => expect(await listed()).toEqual(sorted(bots.map((b) => `${b}:flood`))),
      { timeout: 20_000, interval: 100 },
    );
  });

  it('finds a burst of follows, without the viewers it knows', async () => {
    await rememberViewers(
      db(),
      [{ platform: 'twitch', userId: 'r1', username: 'r1', displayName: 'r1' }],
      { at: new Date(Date.now() - DAY) },
    );
    await startCore({ autoFollows: true, followThreshold: 30 });
    await send('follow', 'r1');
    for (let i = 0; i < 29; i++) await send('follow', `bot${i}`);
    await sleep(1000);
    expect(await db().select().from(panics)).toHaveLength(0); // 29 strangers are not 30
    for (let i = 29; i < 300; i++) void send('follow', `bot${i}`);
    const crossed = Date.now();
    expect((await startedAt()) - crossed).toBeLessThan(2000);
    const bots = Array.from({ length: 300 }, (_, i) => `bot${i}:burst`);
    await vi.waitFor(async () => expect(await listed()).toEqual(sorted(bots)), {
      timeout: 20_000,
      interval: 100,
    });
  });
});

const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];

async function addProbe(name: string, clause: Record<string, unknown>) {
  const [action] = await db().insert(actions).values({ name, enabled: true }).returning();
  await db()
    .insert(triggers)
    .values({
      actionId: action.id,
      triggerType: 'event',
      conditionTree: { kind: 'clause', clause },
    } as never);
  await db()
    .insert(actionSteps)
    .values({ actionId: action.id, position: 0, stepType: 'test.arrived', params: {} } as never);
  waits[name] = [];
}

/** Statements per table and kind, as the pool sends them. */
function countStatements() {
  const counts = new Map<string, number>();
  const spy = vi.spyOn(db().$client, 'query');
  return () => {
    for (const [query] of spy.mock.calls as unknown as [{ text?: string } | string][]) {
      const text = typeof query === 'string' ? query : (query.text ?? '');
      const table = /(?:from|into|update)\s+"?(\w+)/i.exec(text)?.[1] ?? '?';
      const key = `${text.trim().split(/\s/)[0].toLowerCase()} ${table}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    spy.mockRestore();
    return [...counts].sort((a, b) => b[1] - a[1]);
  };
}

const RAID = ['a big raid, everyone writes something else', () => chatter(), {}] as const;
const HATE_RAID = [
  'a hate raid, everyone writes the same',
  () => HATE,
  { autoMessages: true },
] as const;

describe.skipIf(!process.env.CORE_LOAD_TEST)('under load', () => {
  it.each([
    [500, 'no seeded actions', ...RAID],
    [500, 'no seeded actions', ...HATE_RAID],
    [100, 'all seeded actions', ...RAID],
    [500, 'all seeded actions', ...RAID],
    [500, 'all seeded actions', ...HATE_RAID],
  ] as const)(
    '%i lines a second, %s: %s',
    async (perSecond, seeded, name, text, settings) => {
      await db()
        .insert(integrations)
        .values({
          name: 'dashboard-settings',
          type: 'settings',
          config: { chatLoggingEnabled: true, eventLoggingEnabled: true },
        } as never);
      await db().execute(sql`
        INSERT INTO chat_messages (platform, user_id, username, content, timestamp)
        SELECT 'twitch', 'old' || i % 5000, 'old', 'an old line', now() - interval '1 day'
        FROM generate_series(1, ${sql.raw(String(HISTORY))}) i`);
      await db().execute(sql`
        INSERT INTO events (platform, type, source_user_id, created_at)
        SELECT 'twitch', 'chat.message', 'old' || i % 5000, now() - interval '1 day'
        FROM generate_series(1, ${sql.raw(String(HISTORY))}) i`);
      await db().execute(sql`ANALYZE`);
      if (seeded === 'all seeded actions') await switchEverythingOn(db(), seeds);
      await addProbe('command', { kind: 'keyword', field: 'command', pattern: 'probe' });
      await addProbe('moderation', { kind: 'keyword', pattern: 'forbidden' });
      await addProbe('alert', { kind: 'eventType', values: ['cheer'] });
      await startCore(settings);

      const statements = countStatements();
      const began = Date.now();
      const lines = perSecond * SECONDS;
      let probes = 0;
      for (let sent = 0; sent < lines; ) {
        const due = Math.min(lines, Math.floor(((Date.now() - began) / 1000) * perSecond));
        for (; sent < due; sent++) {
          // A new viewer's first line makes core publish a second event.
          void chat(`x${sent % VIEWERS}`, text(), { isFirstTimeChatter: sent < VIEWERS });
          if (sent % (perSecond / 5) !== 0) continue;
          probes++;
          const probe = (kind: string) => ({ probe: kind, sentAt: Date.now() });
          void send('chat.command', 'mod', {
            command: 'probe',
            rawText: '!probe',
            userLevel: 'moderator',
            ...probe('command'),
          });
          void chat('x1', `forbidden ${chatter()}`, probe('moderation'));
          void send('cheer', 'fan', { bits: 100, ...probe('alert') });
        }
        await sleep(5);
      }
      const sentIn = Date.now() - began;
      const open = () => Object.values(waits).some((w) => w.length < probes);
      while (open() && Date.now() - began < sentIn * 3) await sleep(100);
      const drained = Math.round((Date.now() - began) / 1000);
      // Given up on: they waited at least this long.
      const unanswered = Object.values(waits).map((w) => probes - w.length);
      for (const w of Object.values(waits)) while (w.length < probes) w.push(Date.now() - began);
      const counts = statements();
      console.log(
        [
          `${perSecond} a second, database +${DB_MS} ms, ${seeded}, ${name}: ${lines} lines in ${SECONDS} s, waited ${drained} s, ${HISTORY} old lines, unanswered ${unanswered}`,
          ...Object.entries(waits).map(
            ([kind, w]) =>
              `  ${kind}: p50 ${percentile(w, 0.5)} ms, p95 ${percentile(w, 0.95)} ms, max ${Math.max(...w)} ms`,
          ),
          ...counts.map(([what, n]) => `  ${what}: ${n} (${(n / lines).toFixed(3)} per line)`),
        ].join('\n'),
      );
      const seen = await db().select().from(seenViewers);
      const [panic] = await db().select().from(panics);
      const start = panic
        ? `${panic.startedAt.getTime() - began} ms after the first line`
        : 'never';
      console.log(
        `  seen_viewers ${seen.length}, listed ${(await listed()).length}, panic started ${start}`,
      );
      expect(unanswered).toEqual([0, 0, 0]);
      for (const w of Object.values(waits)) {
        expect(percentile(w, 0.5)).toBeLessThan(50);
        expect(percentile(w, 0.95)).toBeLessThan(250);
      }
    },
    SECONDS * 6000 + 120_000,
  );
});
