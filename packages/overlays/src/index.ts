import { createServer } from 'node:http';
import { closeDb, createDb, type Database, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  initPyroscope,
  intEnv,
  type OutboundCommand,
  registerGracefulShutdown,
  supportKey,
} from '@streamtool/shared';
import { setAlertsEnabled, startAlertsGatePolling } from './alerts-gate.js';
import { ensureClipsDir } from './clips.js';
import { PORT } from './config.js';
import { startUserOverlayDiscovery } from './discovery.js';
import { GameLinks } from './game-link.js';
import { createHttpApp } from './http.js';
import { createNowPlaying } from './now-playing.js';
import { usePokeCache } from './pokeball.js';
import {
  consumeEventsGroup,
  createRedisClients,
  resolveEventsConsumerName,
  type StreamEvent,
  subscribeToCommands,
  TTS_QUEUE_CHANNEL,
} from './redis.js';
import { BUILTIN_OVERLAY_NAMES } from './registry.js';
import { startScreenFilterPolling } from './screen-filter.js';
import { liveSettings, settingsSchema } from './settings.js';
import { enqueueShoutout, shoutoutFromEvent, tickShoutouts } from './shoutout.js';
import { startSupportTracker } from './support-tracker.js';
import {
  addUnitsOnce,
  currentPeriodKey,
  extractUnits,
  FINANCIAL_EVENT_TYPES,
  getTipCupConfig,
  markSessionStart,
} from './tip-cup.js';
import { TTS_PLAYER_OVERLAY, toPlayerItem } from './tts-player.js';
import { filterFxData, recordBlock, startViewerFilter } from './viewer-filter.js';
import { broadcastStreamEvent, createOverlayWsServer, pushToOverlay } from './ws-server.js';

const log = createLogger('overlays');

// Own consumer group, separate from core's 'core-consumers' — Redis Streams consumer groups
// track delivery independently per group, so overlays gets every stream entry delivered to IT
// exactly once regardless of what core (a different group) has already read/acked. This is what
// makes the two services' consumption independent: core being down/slow/restarting has no effect
// on what overlays receives, and vice versa — the previous pub/sub-based subscribeToEvents had
// no such isolation (a message published while overlays' process wasn't running was simply lost,
// with no group/PEL/redelivery to recover it).
const EVENTS_CONSUMER_GROUP = process.env.OVERLAYS_EVENTS_CONSUMER_GROUP ?? 'overlays-consumers';
// Stable consumer identity — see resolveEventsConsumerName's own doc comment in
// @streamtool/shared and core's EVENTS_CONSUMER_NAME (packages/core/src/index.ts) for the full
// C3 background on why this replaced a hostname+pid pattern.
const EVENTS_CONSUMER_NAME = resolveEventsConsumerName('OVERLAYS_CONSUMER_NAME');

function handleOverlayTriggerCommand(database: Database, command: OutboundCommand): void {
  const overlay = typeof command.payload.overlay === 'string' ? command.payload.overlay : undefined;
  const type = typeof command.payload.type === 'string' ? command.payload.type : 'overlay.trigger';
  const data = (command.payload.data as Record<string, unknown>) ?? {};
  if (
    (type === 'alert.block_user' || type === 'alert.unblock_user') &&
    typeof data.userId === 'string'
  ) {
    void recordBlock(database, data.userId, type === 'alert.block_user');
  }
  if (overlay === 'emote-fx') {
    const shown = filterFxData(data);
    if (shown) pushToOverlay(overlay, type, shown);
    return;
  }
  if (overlay) {
    pushToOverlay(overlay, type, data);
    return;
  }
  // no target overlay named — fan out to every built-in overlay currently connected
  for (const name of BUILTIN_OVERLAY_NAMES) pushToOverlay(name, type, data);
}

// Command types the rest of the system (e.g. PR #5's TTS/media queue) publishes directly on
// COMMANDS_CHANNEL with target: 'overlays', rather than wrapped in overlay.trigger's payload
// shape — accepted as first-class here so media-request works without an upstream change.
const DIRECT_COMMAND_TARGET_OVERLAY: Record<string, string> = {
  'media.play': 'media-request',
  'media.skip': 'media-request',
};

function handleCommand(database: Database, command: OutboundCommand): void {
  // subscribeToCommands is now the generic @streamtool/shared version (no target filtering,
  // per docs/redis-streams-migration.md's Phase 0 consolidation) — filter to our own target here,
  // same as twitch/tts/integrations' commands.ts already did before this consolidation.
  if (command.target !== 'overlays') return;
  if (command.type === 'shoutout.request') {
    const { platform, login, userId } = command.payload as Record<string, string | undefined>;
    if (!login) return;
    void enqueueShoutout(database, {
      platform: platform ?? 'twitch',
      login,
      displayName: login,
      userId,
      reason: 'manual',
    })
      .then((queued) => (queued ? tickShoutouts(database) : undefined))
      .catch((err) => log.error('shoutout request failed', { error: err }));
    return;
  }
  if (command.type === 'overlay.trigger') {
    handleOverlayTriggerCommand(database, command);
    return;
  }
  if (command.type === 'alerts.gate') {
    setAlertsEnabled(command.payload.enabled !== false);
    return;
  }
  const overlay = DIRECT_COMMAND_TARGET_OVERLAY[command.type];
  if (overlay) pushToOverlay(overlay, command.type, command.payload);
}

async function main() {
  await initOtel('overlays');
  await initPyroscope('overlays');
  const db = createDb();
  await waitForSchema(db);
  usePokeCache(db);
  const { eventsConsumerRedis, commandsSubscriber, healthRedis } = createRedisClients();

  markSessionStart();
  await startUserOverlayDiscovery(db);
  await ensureClipsDir();
  const alertsGateTimer = startAlertsGatePolling(db);
  const viewerFilterTimer = await startViewerFilter(db);

  // Starts waiting shoutouts and writes off cards nobody reported done.
  const shoutoutTimer = setInterval(() => {
    tickShoutouts(db).catch((err) => log.error('shoutout tick failed', { error: err }));
  }, 2_000);
  const screenFilterTimer = startScreenFilterPolling(db);

  const nowPlaying = createNowPlaying(db, (track) =>
    pushToOverlay('now-playing', 'now-playing.update', { track }),
  );
  const stopNowPlaying = nowPlaying.start();
  const app = createHttpApp(db, healthRedis, nowPlaying);
  const server = createServer(app);
  createOverlayWsServer(server, async (overlay) =>
    settingsSchema(overlay) ? liveSettings(db, overlay) : null,
  );
  const gameLinks = new GameLinks(db, healthRedis);
  gameLinks.attach(server);

  // Every StreamEvent this service needs — broadcastStreamEvent (fan-out to connected overlay
  // WS clients) and the tip-cup total's financial-event bump — arrives here. Streams-backed (via
  // consumeEventsGroup) rather than pub/sub: a restart, a rolling deploy, or a brief Redis blip
  // no longer silently drops whatever events fired during the gap. Any handler failure below is
  // caught (not rethrown) so it's treated as "handled" and acked, same fire-and-forget-but-logged
  // semantics the old pub/sub handler had for tip-cup's own .catch() — a missed tip-cup update
  // just means the total lags one event behind, not something worth retrying/redelivering.
  async function onEvent(event: StreamEvent): Promise<void> {
    broadcastStreamEvent(event);
    void shoutoutFromEvent(db, event);

    // skip the config lookup (and its DB round trip on a cache miss) entirely for the vast
    // majority of events — only cheer/subscribe/superchat/gift/donation ever move the total
    if (!FINANCIAL_EVENT_TYPES.has(event.type)) return;

    try {
      const config = await getTipCupConfig(db);
      const units = extractUnits(event, config.conversionRates);
      if (units === null || units === 0) return;
      const periodKey = currentPeriodKey(config.resetPeriod, config.timezone);
      const total = await addUnitsOnce(db, supportKey(event), periodKey, units);
      if (total === null) return;
      pushToOverlay('tip-cup', 'tip-cup.update', {
        total,
        goal: config.goalUnits,
        unitLabel: config.unitLabel,
      });
    } catch (err) {
      log.error('tip-cup update failed', { error: err });
    }
  }

  const eventsGroup = consumeEventsGroup({
    redis: eventsConsumerRedis,
    groupName: EVENTS_CONSUMER_GROUP,
    consumerName: EVENTS_CONSUMER_NAME,
    onEvent,
    logger: log,
    blockMs: intEnv('OVERLAYS_EVENTS_BLOCK_MS', 5000),
    count: intEnv('OVERLAYS_EVENTS_READ_COUNT', 32),
    claimIdleMs: intEnv('OVERLAYS_EVENTS_CLAIM_IDLE_MS', 30_000),
    claimIntervalMs: intEnv('OVERLAYS_EVENTS_CLAIM_INTERVAL_MS', 30_000),
    claimBatchSize: intEnv('OVERLAYS_EVENTS_CLAIM_BATCH', 50),
    maxDeliveries: intEnv('OVERLAYS_EVENTS_MAX_DELIVERIES', 5),
  });
  log.info('consuming streamtool:events:stream via consumer group', {
    group: EVENTS_CONSUMER_GROUP,
    consumer: EVENTS_CONSUMER_NAME,
  });
  // Broadcasting to connected overlay WS clients and bumping the tip-cup total are both cheap,
  // best-effort operations with no durable side effect worth retrying (unlike core's action
  // engine) — a rejection here would just mean this whole loop stopped consuming, which is still
  // worth surfacing loudly rather than limping along silently.
  eventsGroup.done.catch((err) => {
    log.error('events consumer group loop failed unrecoverably', { error: err });
    process.exit(1);
  });

  // Follows and support for the subathon clock, counted once each (support-tracker.ts).
  const supportTracker = startSupportTracker(db);

  subscribeToCommands(commandsSubscriber, (command) => {
    try {
      handleCommand(db, command);
      gameLinks.onCommand(command);
    } catch (err) {
      log.error('command handling failed', { error: err });
    }
  });

  commandsSubscriber.subscribe(TTS_QUEUE_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to the tts queue channel', { error: err });
  });
  commandsSubscriber.on('message', (channel, message) => {
    if (channel !== TTS_QUEUE_CHANNEL) return;
    try {
      pushToOverlay(TTS_PLAYER_OVERLAY, 'tts.now-playing', {
        current: toPlayerItem(JSON.parse(message).current),
      });
    } catch (err) {
      log.error('bad tts queue update', { error: err });
    }
  });

  server.listen(PORT, () => {
    log.info(`listening on :${PORT} (HTTP + overlay WS at /overlays/<name>/ws)`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'overlays',
    server,
    onStop: [
      () => commandsSubscriber.unsubscribe(),
      () => clearInterval(alertsGateTimer),
      () => gameLinks.stop(),
      () => clearInterval(viewerFilterTimer),
      () => clearInterval(shoutoutTimer),
      () => clearInterval(screenFilterTimer),
      () => supportTracker.stop(),
      () => stopNowPlaying(),
      async () => {
        eventsGroup.stop();
        await eventsGroup.done.catch(() => {}); // already logged by the .catch() above if it rejected
      },
    ],
    redisClients: [eventsConsumerRedis, commandsSubscriber, healthRedis, supportTracker.redis],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
