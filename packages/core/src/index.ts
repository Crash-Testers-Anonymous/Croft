import { createServer } from 'node:http';
import path from 'node:path';
import { closeDb, createDb } from '@streamtool/db';
// Separate subpath import, not the main barrel — see run-migrations.ts's own doc comment for why
// (Turbopack chokes bundling it into the dashboard's build if it's in the shared barrel export).
import { runMigrations } from '@streamtool/db/run-migrations';
import {
  createLogger,
  flushErrorSink,
  GAME_OP_RESULTS_CHANNEL,
  GUEST_EVENTS_STREAM,
  initOtel,
  initPyroscope,
  intEnv,
  recordEventProcessing,
  registerGracefulShutdown,
  type StreamEvent,
  setEventBacklogSize,
  startEventStreamMetricsPoller,
} from '@streamtool/shared';
import { initErrorReporting } from '@streamtool/shared/errreport';
import { handleChatFeatureEvent, startChatFeatureCleanup } from './chat-features.js';
import { ConcurrencyLimiter } from './concurrency.js';
import { countChatLine } from './engine/chat-lines.js';
import { startRunEngine } from './engine/start.js';
import { type ExecutorDeps, handleInboundEvent, runActionById } from './executor.js';
import { publishFirstMessage } from './first-message.js';
import { gameEffects } from './game-effects/service.js';
import { startCatchLoop } from './games/catch-game.js';
import { startScreenCleanup } from './games/screen-cleanup.js';
import { startGameLoop } from './games/tick.js';
import { createHttpApp } from './http.js';
import { logInboundEvent } from './logging.js';
import { registerBuiltinSteps } from './plugins/builtin.js';
import { loadPlugins } from './plugins/discovery.js';
import { registerDispatchSteps } from './plugins/dispatch.js';
import {
  consumeEventsGroup,
  createRedisClient,
  createRedisClients,
  resolveEventsConsumerName,
  subscribeToActionsChanged,
} from './redis.js';
import * as repo from './repo.js';
import {
  startRetentionPruneLoop,
  startScheduledTriggerLoop,
  startWatchTimeLoop,
} from './scheduler.js';
import { startChatSessionIfNew } from './stream-session.js';
import { createTwitchTools } from './twitch-tools/index.js';
import { registerTwitchToolSteps } from './twitch-tools/steps.js';
import { startWriteBatcher, stopWriteBatcher } from './write-batcher.js';
import { broadcastEvent, broadcastRaw, createWsServer } from './ws.js';

const log = createLogger('core');

const PORT = Number(process.env.PORT ?? 4000);
const WS_AUTH_TOKEN = process.env.CORE_WS_TOKEN; // unset = no auth required outside production, see ws.ts
const MAX_CONCURRENT_EVENTS = Number(process.env.CORE_MAX_CONCURRENT_EVENTS ?? 32);
const EVENT_BACKLOG_WARN_THRESHOLD = 200;
// Matches the `plugins/` volume mount in docker-compose.yml / helm/streamtool's plugins-pvc.yaml,
// both of which mount onto /repo/plugins — the core container's WORKDIR (see its Dockerfile).
const PLUGINS_DIR = process.env.PLUGINS_DIR ?? path.join(process.cwd(), 'plugins');

// --- Redis Streams consumer-group tunables (docs/redis-streams-migration.md Phase 2) ---
// intEnv (from @streamtool/shared) is the shared validate-and-fall-back-on-garbage-input env
// parser — a blank/non-numeric env var falls back to the default instead of producing NaN and
// silently breaking the consumer loop (e.g. `BLOCK NaN` from a bad CORE_EVENTS_BLOCK_MS would be
// a confusing way to find out).

const EVENTS_CONSUMER_GROUP = process.env.CORE_EVENTS_CONSUMER_GROUP ?? 'core-consumers';
// Stable consumer identity (C3 in the engineering review — see resolveEventsConsumerName's own
// doc comment in @streamtool/shared for the full "why not hostname+pid" background). Was
// `${os.hostname()}-${process.pid}`: under Docker/k8s hostname is the container ID (changes on
// every recreation) and pid changes on every restart, so the consumer group's member list only
// ever grew, with nothing anywhere calling XGROUP DELCONSUMER — verified live at 39 registered
// consumers for a service hard-capped at 1 replica. CORE_CONSUMER_NAME lets an operator pin an
// exact stable identity (e.g. a StatefulSet ordinal); unset falls back to hostname alone, which
// consumeEventsGroup's own periodic reapStaleConsumers pass then cleans up if it still isn't
// stable across recreations. Logged at startup below since it's the identifier operators need to
// read XPENDING/XCLAIM output against.
const EVENTS_CONSUMER_NAME = resolveEventsConsumerName('CORE_CONSUMER_NAME');

async function main() {
  // Best-effort fallback if OTEL_ENABLED=true without the --import preload wired up (see
  // @streamtool/shared's otel-preload.ts/otel.ts) — still gets the SDK/resource/custom-metrics
  // pipeline running, but full http/pg/ioredis auto-instrumentation needs the preload. No-op
  // (and no dynamic import at all) when OTEL_ENABLED is unset.
  initErrorReporting({ component: 'core' });
  await initOtel('core');
  await initPyroscope('core');

  const db = createDb();
  // Applies any pending Drizzle migrations before anything else touches the schema — a brand-new
  // Postgres volume otherwise needs someone to manually run `make db-migrate` first, and every
  // other service in the stack (twitch, youtube, ...) just crash-loops with "relation ... does
  // not exist" until that happens. Safe for a multi-replica core (or a concurrent `make
  // db-migrate` run) via a Postgres advisory lock — see runMigrations' own doc comment.
  await runMigrations(db);
  const { publisher, subscriber } = createRedisClients();
  // Dedicated connection for the events consumer-group loop — XREADGROUP's BLOCK occupies
  // whichever connection it's issued on for up to CORE_EVENTS_BLOCK_MS at a time, so it can't
  // share `subscriber` (already in pub/sub mode for subscribeToActionsChanged, which ioredis
  // restricts to (P)SUBSCRIBE/(P)UNSUBSCRIBE only) or `publisher` (used for XADD/PUBLISH on the
  // hot path elsewhere in this file and in executor.ts's dispatch steps).
  const eventsConsumerRedis = createRedisClient();
  const deps: ExecutorDeps = { db, publisher };

  registerDispatchSteps(publisher);
  registerBuiltinSteps({ db, publisher, wsBroadcast: broadcastRaw });
  // Third-party/custom action-step plugins register on top of the built-ins above — see
  // plugins/discovery.ts for exactly what "loading a plugin" means today.
  await loadPlugins(db, PLUGINS_DIR);

  // Run history, per-action queues and failure reports from other services.
  const stopRunEngine = await startRunEngine(deps, subscriber);

  const twitchTools = createTwitchTools({ db, publisher });
  registerTwitchToolSteps(twitchTools);
  await twitchTools.start();

  const app = createHttpApp(deps, twitchTools);
  const server = createServer(app);
  createWsServer(server, deps, WS_AUTH_TOKEN);

  // Cache invalidated on every action/trigger/step write via http.ts — see repo.ts's
  // loadEnabledEventActions and redis.ts's publishActionsChanged/subscribeToActionsChanged (the
  // latter is what keeps a SECOND core replica's cache in sync with an edit made against the
  // first's REST API).
  subscribeToActionsChanged(subscriber, () => {
    repo.invalidateActionCache();
    deps.runs?.invalidate();
  });

  // Bounds how many events are processed concurrently — Redis keeps delivering messages
  // regardless of how fast the previous one finished, so an unbounded handler here means a raid
  // or gift-sub bomb opens unboundedly many concurrent DB connections at once. See concurrency.ts.
  //
  // Still doing exactly this job under consumeEventsGroup below: prefetch (COUNT) is decoupled
  // from processing concurrency there specifically so this limiter — not the stream read's batch
  // size — is what bounds concurrent DB-touching work. See consumeEventsGroup's doc comment in
  // @streamtool/shared's redis-bus.ts for the full reasoning.
  const eventLimiter = new ConcurrencyLimiter(MAX_CONCURRENT_EVENTS);

  // Game effects (docs/GAME-EFFECTS.md): reads the normal events next to the action engine, and is the
  // only reader of guest streamers' events. start() also carries on what a restart interrupted.
  const effectsEngine = gameEffects(db, publisher);
  const guestEventsRedis = createRedisClient();
  const guestEventsGroup = consumeEventsGroup({
    redis: guestEventsRedis,
    stream: GUEST_EVENTS_STREAM,
    groupName: 'core-guest-consumers',
    consumerName: EVENTS_CONSUMER_NAME,
    onEvent: (event) => effectsEngine.receive(event),
    logger: log,
  });
  guestEventsGroup.done.catch((err) => {
    log.error('guest events loop failed unrecoverably', { error: err });
    process.exit(1);
  });
  subscriber.subscribe(GAME_OP_RESULTS_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to game operation results', { error: err });
  });
  subscriber.on('message', (channel) => {
    if (channel === GAME_OP_RESULTS_CHANNEL) void effectsEngine.kick();
  });
  effectsEngine.start();

  async function onInboundEvent(event: StreamEvent): Promise<void> {
    if (event.type === 'chat.command') {
      log.info('received chat.command event', {
        eventId: event.id,
        platform: event.platform,
        command: (event.data as { command?: unknown } | undefined)?.command,
        username: event.source.username,
      });
    }
    if (event.type === 'stream.online') {
      // Clears the "who has chatted this stream" set when a new broadcast starts. Awaited so it
      // reads the sessions before logInboundEvent below opens this platform's own row.
      await startChatSessionIfNew(db, publisher).catch((err) =>
        log.error('failed to reset first-time-chatter tracking', { error: err }),
      );
    }
    if (event.type === 'stream.category_change') {
      // Backs game-aware counters (counter.increment/decrement's resetOnGameChange scoping,
      // see repo.ts's adjustCounter) — best-effort, same fire-and-forget treatment as the dashboard
      // log write below, since a missed write just means a counter's scope lags one game behind.
      const categoryName = (event.data as { categoryName?: unknown } | undefined)?.categoryName;
      void repo
        .setVariable(
          db,
          'global',
          'current_game',
          typeof categoryName === 'string' ? categoryName : null,
        )
        .catch((err) => log.error('failed to update current_game variable', { error: err }));
    }
    broadcastEvent(event);
    // Never rejects; not awaited, so chat is not held up by it.
    void handleChatFeatureEvent(db, publisher, event);
    void publishFirstMessage(publisher, event).catch((err) =>
      log.error('failed to publish chat.first_message', { error: err }),
    );
    countChatLine(event);
    const effects = effectsEngine
      .receive(event)
      .catch((err) => log.error('game effects failed on an event', { error: err }));
    void twitchTools
      .onEvent(event)
      .catch((err) => log.error('twitch tools failed on an event', { error: err }));
    void logInboundEvent(event, db); // best-effort dashboard log write, not part of the delivery
    // guarantee below — same fire-and-forget treatment it got under the old PUBLISH/SUBSCRIBE path.
    const handled = eventLimiter.run(async () => {
      try {
        await recordEventProcessing(event.platform, event.type, async () => {
          const loadedActions = await repo.loadEnabledEventActions(db);
          await handleInboundEvent(event, loadedActions, deps);
        });
      } catch (err) {
        // Caught and logged here, same as the old subscribeToEvents handler — a "handled
        // failure" per docs/redis-streams-migration.md Phase 2 ("XACK after handleInboundEvent
        // resolves (success or handled failure)"), so this still resolves (and gets XACK'd by
        // consumeEventsGroup) rather than triggering a redelivery. Redelivery/dead-lettering is
        // reserved for exceptions that escape this whole function — see the outer `await handled`
        // below and consumeEventsGroup's own doc comment.
        log.error('error handling inbound event', { eventId: event.id, error: err });
      } finally {
        setEventBacklogSize(eventLimiter.pending);
      }
    });
    setEventBacklogSize(eventLimiter.pending);
    if (eventLimiter.pending > 0 && eventLimiter.pending % EVENT_BACKLOG_WARN_THRESHOLD === 0) {
      log.warn('event handling backlog', { pending: eventLimiter.pending });
    }
    // Awaited — unlike the old pub/sub handler's fire-and-forget `void eventLimiter.run(...)` —
    // so consumeEventsGroup only XACKs this stream entry once the event has actually finished
    // processing (or its error was caught and logged above), instead of acking the instant it was
    // handed off to the limiter's queue.
    await handled;
    await effects;
  }

  const eventsGroup = consumeEventsGroup({
    redis: eventsConsumerRedis,
    groupName: EVENTS_CONSUMER_GROUP,
    consumerName: EVENTS_CONSUMER_NAME,
    onEvent: onInboundEvent,
    logger: log,
    blockMs: intEnv('CORE_EVENTS_BLOCK_MS', 5000),
    count: intEnv('CORE_EVENTS_READ_COUNT', 32),
    claimIdleMs: intEnv('CORE_EVENTS_CLAIM_IDLE_MS', 30_000),
    claimIntervalMs: intEnv('CORE_EVENTS_CLAIM_INTERVAL_MS', 30_000),
    claimBatchSize: intEnv('CORE_EVENTS_CLAIM_BATCH', 50),
    maxDeliveries: intEnv('CORE_EVENTS_MAX_DELIVERIES', 5),
    // Bounds how many stream entries this loop will let pile up dispatched-but-unresolved
    // before it pauses XREADGROUP — see consumeEventsGroup's own `maxInFlight` doc comment in
    // @streamtool/shared's redis-bus.ts. Defaults to 4x the read count, same as that function's
    // own default; broken out as its own env var (rather than just relying on the default) since
    // it's the actual backstop for MAX_CONCURRENT_EVENTS' own queue having no ceiling of its own.
    maxInFlight: intEnv('CORE_EVENTS_MAX_IN_FLIGHT', intEnv('CORE_EVENTS_READ_COUNT', 32) * 4),
  });
  log.info('consuming streamtool:events:stream via consumer group', {
    group: EVENTS_CONSUMER_GROUP,
    consumer: EVENTS_CONSUMER_NAME,
  });
  // The loop runs for the life of the process (see registerGracefulShutdown's onStop below for
  // how it's stopped) — a rejection here means it hit something it couldn't recover from (e.g.
  // XGROUP CREATE failing for a reason other than BUSYGROUP), which is fatal for core: every
  // triggered action, loyalty award, and scheduled trigger in the product runs off this loop, so
  // limping along without it would fail silently rather than loudly.
  eventsGroup.done.catch((err) => {
    log.error('events consumer group loop failed unrecoverably', { error: err });
    process.exit(1);
  });

  const scheduledTriggerLoop = startScheduledTriggerLoop(deps);
  const watchTimeLoop = startWatchTimeLoop(deps);
  const retentionPruneLoop = startRetentionPruneLoop(deps);
  const writeBatcherLoop = startWriteBatcher(db);
  const catchLoop = startCatchLoop(deps);
  const screenCleanup = startScreenCleanup(db);
  const stopGameLoop = startGameLoop({ db, publisher }, (actionId, event) =>
    runActionById(actionId, event, deps, 0, { origin: 'action' }),
  );
  // DLQ depth + per-group consumer lag, surfaced as OTel gauges (streamtool_events_dlq_depth,
  // streamtool_events_consumer_lag/_pending — see @streamtool/shared's event-stream-metrics.ts)
  // — a no-op when OTEL_ENABLED is unset, same as every other metric in this codebase. Reuses
  // `publisher` rather than opening a fourth Redis connection: XLEN/XINFO are quick, non-blocking
  // commands, so they can safely share a connection also used for other non-blocking work (unlike
  // eventsConsumerRedis's dedicated XREADGROUP-blocking connection, or subscriber's pub/sub-only
  // mode restriction).
  const eventStreamMetricsPoller = startEventStreamMetricsPoller({
    redis: publisher,
    logger: log,
    intervalMs: intEnv('CORE_EVENT_STREAM_METRICS_INTERVAL_MS', 30_000),
  });

  server.listen(PORT, () => {
    log.info(`listening on :${PORT} (HTTP + WS at /ws)`, { port: PORT });
  });

  const chatFeatureCleanup = startChatFeatureCleanup(db);

  registerGracefulShutdown({
    serviceName: 'core',
    server,
    onStop: [
      () => clearInterval(scheduledTriggerLoop),
      () => stopRunEngine(),
      () => clearInterval(watchTimeLoop),
      () => clearInterval(retentionPruneLoop),
      () => clearInterval(writeBatcherLoop),
      () => clearInterval(catchLoop),
      () => clearInterval(screenCleanup),
      stopGameLoop,
      () => twitchTools.stop(),
      () => clearInterval(chatFeatureCleanup),
      () => eventStreamMetricsPoller.stop(),
      // Stop taking new inbound events before waiting for whatever's already running/queued to
      // finish — otherwise the subscriber could keep handing eventLimiter more work for the
      // whole length of the drain window below. subscriber.unsubscribe() still matters here too:
      // it's still live for subscribeToActionsChanged's cache-invalidation pub/sub, unrelated to
      // the events consumer group.
      () => subscriber.unsubscribe(),
      // eventsGroup.stop() requests the read loop stop pulling new entries after its current
      // XREADGROUP call returns; eventsGroup.done resolves once that's happened AND every entry
      // already dispatched (from the last batch/reclaim pass) has been acked or dead-lettered —
      // see consumeEventsGroup's own doc comment. eventLimiter.waitIdle() below is kept as a
      // belt-and-braces second check: by the time eventsGroup.done resolves the limiter should
      // already be idle (onInboundEvent awaits eventLimiter.run before resolving, which is what
      // eventsGroup.done itself waits on), but there's no harm confirming it explicitly rather
      // than assuming that invariant holds forever as this code evolves.
      async () => {
        eventsGroup.stop();
        await eventsGroup.done.catch(() => {}); // already logged by the .catch() above if it rejected
        await eventLimiter.waitIdle();
        guestEventsGroup.stop();
        await guestEventsGroup.done.catch(() => {});
        await effectsEngine.stop();
        // H3: drains whatever's still buffered — sequenced inside THIS hook, not a separate
        // onStop array entry, because registerGracefulShutdown runs every onStop hook
        // concurrently via Promise.all (see shutdown.ts), not in array order. A separate entry
        // would race this one instead of reliably running after it, risking a still-in-flight
        // onInboundEvent (from eventLimiter.waitIdle() above) buffering one more row after the
        // "final" flush already ran. Awaiting it right here, after eventLimiter.waitIdle()
        // resolves, is the only way to guarantee nothing buffers after this flush.
        await stopWriteBatcher();
      },
    ],
    redisClients: [publisher, subscriber, eventsConsumerRedis, guestEventsRedis],
    pgPool: { end: closeDb },
  });
}

main().catch(async (err) => {
  log.error('fatal error during startup', { error: err });
  await flushErrorSink();
  process.exit(1);
});
