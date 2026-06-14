import { createServer } from 'node:http';
import path from 'node:path';
import { closeDb, createDb } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  recordEventProcessing,
  registerGracefulShutdown,
  setEventBacklogSize,
} from '@streamtool/shared';
import { ConcurrencyLimiter } from './concurrency.js';
import { type ExecutorDeps, handleInboundEvent } from './executor.js';
import { createHttpApp } from './http.js';
import { logInboundEvent } from './logging.js';
import { registerBuiltinSteps } from './plugins/builtin.js';
import { loadPlugins } from './plugins/discovery.js';
import { registerDispatchSteps } from './plugins/dispatch.js';
import { createRedisClients, subscribeToActionsChanged, subscribeToEvents } from './redis.js';
import * as repo from './repo.js';
import {
  startRetentionPruneLoop,
  startScheduledTriggerLoop,
  startWatchTimeLoop,
} from './scheduler.js';
import { broadcastEvent, broadcastRaw, createWsServer } from './ws.js';

const log = createLogger('core');

const PORT = Number(process.env.PORT ?? 4000);
const WS_AUTH_TOKEN = process.env.CORE_WS_TOKEN; // unset = no auth required outside production, see ws.ts
const MAX_CONCURRENT_EVENTS = Number(process.env.CORE_MAX_CONCURRENT_EVENTS ?? 32);
const EVENT_BACKLOG_WARN_THRESHOLD = 200;
// Matches the `plugins/` volume mount in docker-compose.yml / helm/streamtool's plugins-pvc.yaml,
// both of which mount onto /repo/plugins — the core container's WORKDIR (see its Dockerfile).
const PLUGINS_DIR = process.env.PLUGINS_DIR ?? path.join(process.cwd(), 'plugins');

async function main() {
  // Best-effort fallback if OTEL_ENABLED=true without the --import preload wired up (see
  // @streamtool/shared's otel-preload.ts/otel.ts) — still gets the SDK/resource/custom-metrics
  // pipeline running, but full http/pg/ioredis auto-instrumentation needs the preload. No-op
  // (and no dynamic import at all) when OTEL_ENABLED is unset.
  await initOtel('core');

  const db = createDb();
  const { publisher, subscriber } = createRedisClients();
  const deps: ExecutorDeps = { db, publisher };

  registerDispatchSteps(publisher);
  registerBuiltinSteps({ db, publisher, wsBroadcast: broadcastRaw });
  // Third-party/custom action-step plugins register on top of the built-ins above — see
  // plugins/discovery.ts for exactly what "loading a plugin" means today.
  await loadPlugins(db, PLUGINS_DIR);

  const app = createHttpApp(deps);
  const server = createServer(app);
  createWsServer(server, deps, WS_AUTH_TOKEN);

  // Cache invalidated on every action/trigger/step write via http.ts — see repo.ts's
  // loadEnabledEventActions and redis.ts's publishActionsChanged/subscribeToActionsChanged (the
  // latter is what keeps a SECOND core replica's cache in sync with an edit made against the
  // first's REST API).
  subscribeToActionsChanged(subscriber, () => repo.invalidateActionCache());

  // Bounds how many events are processed concurrently — Redis keeps delivering messages
  // regardless of how fast the previous one finished, so an unbounded handler here means a raid
  // or gift-sub bomb opens unboundedly many concurrent DB connections at once. See concurrency.ts.
  const eventLimiter = new ConcurrencyLimiter(MAX_CONCURRENT_EVENTS);

  subscribeToEvents(subscriber, (event) => {
    broadcastEvent(event);
    void logInboundEvent(event, db);
    void eventLimiter.run(async () => {
      try {
        await recordEventProcessing(event.platform, event.type, async () => {
          const loadedActions = await repo.loadEnabledEventActions(db);
          await handleInboundEvent(event, loadedActions, deps);
        });
      } catch (err) {
        log.error('error handling inbound event', { eventId: event.id, error: err });
      } finally {
        setEventBacklogSize(eventLimiter.pending);
      }
    });
    setEventBacklogSize(eventLimiter.pending);
    if (eventLimiter.pending > 0 && eventLimiter.pending % EVENT_BACKLOG_WARN_THRESHOLD === 0) {
      log.warn('event handling backlog', { pending: eventLimiter.pending });
    }
  });

  const scheduledTriggerLoop = startScheduledTriggerLoop(deps);
  const watchTimeLoop = startWatchTimeLoop(deps);
  const retentionPruneLoop = startRetentionPruneLoop(deps);

  server.listen(PORT, () => {
    log.info(`listening on :${PORT} (HTTP + WS at /ws)`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'core',
    server,
    onStop: [
      () => clearInterval(scheduledTriggerLoop),
      () => clearInterval(watchTimeLoop),
      () => clearInterval(retentionPruneLoop),
      // Stop taking new inbound events before waiting for whatever's already running/queued to
      // finish — otherwise the subscriber could keep handing eventLimiter more work for the
      // whole length of the drain window below.
      () => subscriber.unsubscribe(),
      () => eventLimiter.waitIdle(),
    ],
    redisClients: [publisher, subscriber],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
