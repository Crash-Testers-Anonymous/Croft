/**
 * A guest streamer's events reach nothing but game effects. Every feature that listens to events is
 * switched on, with its real code on real Postgres and Valkey; then the same events are sent once
 * as a guest's (into both streams) and once as our own.
 */
import {
  actions,
  controlSubathon,
  integrations,
  overlaySettings,
  speechConfig,
  streamSessions,
  viewerWalkons,
} from '@streamtool/db';
import {
  COMMANDS_CHANNEL,
  consumeEventsGroup,
  encryptSecret,
  GUEST_EVENTS_STREAM,
  type OutboundCommand,
  STREAM_EVENTS_STREAM,
  type StreamEvent,
} from '@streamtool/shared';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { handleChatFeatureEvent } from '../src/chat-features.js';
import { RunStore } from '../src/engine/runs.js';
import { type ExecutorDeps, handleInboundEvent } from '../src/executor.js';
import { publishFirstMessage } from '../src/first-message.js';
import { logInboundEvent } from '../src/logging.js';
import { registerBuiltinSteps } from '../src/plugins/builtin.js';
import { registerDispatchSteps } from '../src/plugins/dispatch.js';
import { invalidateActionCache } from '../src/repo/actions.js';
import { setScreenSettings } from '../src/repo/screen.js';
import * as repo from '../src/repo.js';
import { createTwitchTools } from '../src/twitch-tools/index.js';
import { writeBlob } from '../src/twitch-tools/settings.js';
import { registerTwitchToolSteps } from '../src/twitch-tools/steps.js';
import { flushAll, startWriteBatcher } from '../src/write-batcher.js';

// Go-live posts must not leave this machine.
vi.mock('@streamtool/shared/net-guard', async (original) => ({
  ...(await original<object>()),
  guardedFetch: async () => new Response('{"id":"1"}'),
}));
// The services are built separately from core, so no normal imports.
const from = (path: string) => import(new URL(`../../${path}`, import.meta.url).href);

let t: TestDatabase;
let valkey: StartedTestContainer;
let redis: Redis;
let listener: Redis;
const stops: (() => unknown)[] = [];
const commands: OutboundCommand[] = [];

beforeAll(async () => {
  process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
  [t, valkey] = await Promise.all([
    startTestDatabase(),
    new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
  ]);
  process.env.REDIS_URL = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
  redis = new Redis(process.env.REDIS_URL);
  listener = new Redis(process.env.REDIS_URL);
  await listener.subscribe(COMMANDS_CHANNEL);
  listener.on('message', (_channel, raw) => commands.push(JSON.parse(raw)));

  await t.db.update(actions).set({ enabled: true });
  await t.db.insert(streamSessions).values({ platform: 'twitch', lastSeenAt: new Date() });
  await t.db.insert(overlaySettings).values([
    { overlay: 'goals', settings: { followOn: true, subOn: true, bitsOn: true, tipOn: true } },
    { overlay: 'highlight', settings: { questionsOpen: true } },
  ]);
  await controlSubathon(t.db, { command: 'start', ms: 3_600_000 });
  await t.db.insert(speechConfig).values({ id: 1, settings: { autoTranslate: true } });
  await t.db.insert(viewerWalkons).values({ platform: 'twitch', userId: 'v1', displayName: 'Vee' });
  const accessToken = encryptSecret('t');
  const logging = { chatLoggingEnabled: true, eventLoggingEnabled: true };
  await t.db.insert(integrations).values([
    { name: 'mastodon', enabled: true, config: { instanceUrl: 'social.example', accessToken } },
    { name: 'dashboard-settings', enabled: true, config: logging },
  ]);
  await writeBlob(t.db, 'panic', { autoMessages: true, messageThreshold: 3, autoFollows: true });
  await setScreenSettings(t.db, 'avatars', { enabled: true });

  const deps: ExecutorDeps = { db: t.db, publisher: redis, runs: new RunStore(t.db) };
  registerDispatchSteps(redis);
  registerBuiltinSteps({ db: t.db, publisher: redis, wsBroadcast: () => {} });
  const twitchTools = createTwitchTools({ db: t.db, publisher: redis });
  registerTwitchToolSteps(twitchTools);
  invalidateActionCache();
  const batcher = startWriteBatcher(t.db);
  stops.push(() => clearInterval(batcher));

  // Everything core does with an event (index.ts), apart from game effects.
  const coreRedis = redis.duplicate();
  const core = consumeEventsGroup({
    redis: coreRedis,
    groupName: 'core-consumers',
    consumerName: 'test',
    logger: { info() {}, warn() {}, error() {} } as never,
    async onEvent(event) {
      await handleChatFeatureEvent(t.db, redis, event);
      await publishFirstMessage(redis, event);
      await twitchTools.onEvent(event);
      await logInboundEvent(event, t.db);
      await handleInboundEvent(event, await repo.loadEnabledEventActions(t.db), deps);
    },
  });
  // The overlays service: support lists, goals, subathon. Its other reader feeds the overlays.
  const { startSupportTracker } = await from('overlays/src/support-tracker.ts');
  const support = startSupportTracker(t.db);
  // The integrations service: go-live posts and the Discord mirror.
  const { startSocial } = await from('integrations/src/social/runtime.ts');
  const discord = {
    name: 'discord',
    enabled: true,
    configRef: { mirrorChannelId: '42' },
    instance: { handleCommand: async () => ({ ok: true }) },
  };
  const stopSocial = startSocial(t.db, [discord]);
  // Events are still being handled when the test ends, so each client is closed only after its
  // reader has finished and acked them.
  stops.push(
    async () => {
      core.stop();
      await core.done;
      coreRedis.disconnect();
    },
    async () => {
      await support.stop();
      support.redis.disconnect();
    },
    stopSocial,
  );
}, 180_000);

afterAll(async () => {
  try {
    await Promise.all(stops.map((stop) => stop()));
  } finally {
    // Also when a reader ended with an error: otherwise the containers stay behind.
    redis?.disconnect();
    listener?.disconnect();
    await Promise.allSettled([t?.stop(), valkey?.stop()]);
  }
});

/** One checksum per table, of everything in it. */
async function tables(): Promise<Record<string, string>> {
  await flushAll();
  const { rows } = await t.db.execute<{ name: string }>(
    sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`,
  );
  const sums = rows.map(async ({ name }) => {
    const all = sql.raw(
      `SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS sum FROM "${name}" x`,
    );
    return [name, String((await t.db.execute<{ sum: string }>(all)).rows[0].sum)] as const;
  });
  return Object.fromEntries(await Promise.all(sums));
}

/** Keys of features in Valkey; what the stream readers keep for themselves is left out. */
const keys = async () =>
  (await redis.keys('*')).filter((k) => !/:stream$|dedup|processed|:dlq/i.test(k)).sort();

const said = (text: string) => ['chat.message', { text, messageId: crypto.randomUUID() }] as const;
const typed = (command: string, ...args: string[]) =>
  [
    'chat.command',
    { command, args, rawText: `!${command} ${args.join(' ')}`, userLevel: 'moderator' },
  ] as const;
const everything = [
  ['stream.online', { title: 'x' }],
  said('hola a todos'),
  said('hola a todos'),
  said('hola a todos'),

  typed('checkin'),
  typed('ask', 'why', 'not'),
  typed('highlight', 'look'),
  ['follow', { eventId: 'f' }],
  ['subscribe', { tier: '1000', eventId: 's' }],
  ['subscribe.gift', { total: 5, tier: '1000', eventId: 'g' }],
  ['cheer', { bits: 500, eventId: 'c' }],
  ['raid', { viewers: 9 }],
  ['viewer.join', {}],
  typed('lurk'),
] as const;
/** Sent later: these take away what the others put there. */
const endings = [
  ['ban', {}],
  ['unban', {}],
  ['chat.clear', {}],
  ['stream.offline', {}],
] as const;

async function send(
  events: typeof everything | typeof endings,
  stream: string,
  channel?: StreamEvent['channel'],
): Promise<void> {
  for (const [type, data] of events) {
    const event = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      platform: 'twitch',
      type,
      source: { userId: 'v1', username: 'vee', displayName: 'Vee' },
      data,
      ...(channel ? { channel } : {}),
    };
    await redis.xadd(stream, '*', 'data', JSON.stringify(event));
  }
}

it("a guest's events change no table, no key and send no command; our own do", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const before = { tables: await tables(), keys: await keys(), commands: commands.length };
  const channel = { kind: 'guest', guestId: 1, login: 'friend' } as const;
  for (const stream of [GUEST_EVENTS_STREAM, STREAM_EVENTS_STREAM]) {
    await send(everything, stream, channel);
    await send(endings, stream, channel);
  }
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect({ tables: await tables(), keys: await keys(), commands: commands.length }).toEqual(before);

  await send(everything, STREAM_EVENTS_STREAM);
  await vi.waitFor(async () => {
    const after = await tables();
    const changed = Object.keys(after).filter((name) => after[name] !== before.tables[name]);
    expect(changed).toEqual(
      expect.arrayContaining([
        'support_events', // support tracker, event list, labels
        'subathon_state',
        'qna_questions',
        'chat_recent', // highlight
        'seen_viewers', // hate raid button, watch time
        'viewer_lurkers',
        'viewer_checkins',
        'viewer_walkons',
        'discord_mirror_lines',
        'go_live_posts',
        'events',
        'chat_messages',
      ]),
    );
    const types = commands.slice(before.commands).map((c) => c.type);
    expect(types).toEqual(expect.arrayContaining(['translate.chat', 'overlay.trigger']));
    expect((await keys()).some((k) => k.includes('panic'))).toBe(true); // hate raid button
  }, 20_000);
  await send(endings, STREAM_EVENTS_STREAM);
  await vi.waitFor(async () => {
    const { chat_removed: removed, stream_sessions: sessions } = await tables();
    expect(removed).not.toBe(before.tables.chat_removed);
    expect(sessions).not.toBe(before.tables.stream_sessions);
  }, 20_000);
}, 90_000);
