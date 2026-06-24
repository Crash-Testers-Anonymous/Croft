import { createServer } from 'node:http';
import { closeDb, createDb } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  type OutboundCommand,
  registerGracefulShutdown,
} from '@streamtool/shared';
import { startAlertsGatePolling } from './alerts-gate.js';
import { PORT } from './config.js';
import { startUserOverlayDiscovery } from './discovery.js';
import { createHttpApp } from './http.js';
import { createRedisClients, subscribeToCommands, subscribeToEvents } from './redis.js';
import { BUILTIN_OVERLAY_NAMES } from './registry.js';
import {
  addUnits,
  currentPeriodKey,
  extractUnits,
  FINANCIAL_EVENT_TYPES,
  getTipCupConfig,
  markSessionStart,
} from './tip-cup.js';
import { broadcastStreamEvent, createOverlayWsServer, pushToOverlay } from './ws-server.js';

const log = createLogger('overlays');

function handleOverlayTriggerCommand(command: OutboundCommand): void {
  const overlay = typeof command.payload.overlay === 'string' ? command.payload.overlay : undefined;
  const type = typeof command.payload.type === 'string' ? command.payload.type : 'overlay.trigger';
  const data = (command.payload.data as Record<string, unknown>) ?? {};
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

function handleCommand(command: OutboundCommand): void {
  // subscribeToCommands is now the generic @streamtool/shared version (no target filtering,
  // per docs/redis-streams-migration.md's Phase 0 consolidation) — filter to our own target here,
  // same as twitch/tts/integrations' commands.ts already did before this consolidation.
  if (command.target !== 'overlays') return;
  if (command.type === 'overlay.trigger') {
    handleOverlayTriggerCommand(command);
    return;
  }
  const overlay = DIRECT_COMMAND_TARGET_OVERLAY[command.type];
  if (overlay) pushToOverlay(overlay, command.type, command.payload);
}

async function main() {
  await initOtel('overlays');
  const db = createDb();
  const { eventsSubscriber, commandsSubscriber } = createRedisClients();

  markSessionStart();
  await startUserOverlayDiscovery(db);
  const alertsGateTimer = startAlertsGatePolling(db);

  const app = createHttpApp(db, eventsSubscriber);
  const server = createServer(app);
  createOverlayWsServer(server);

  subscribeToEvents(eventsSubscriber, (event) => {
    broadcastStreamEvent(event);

    // skip the config lookup (and its DB round trip on a cache miss) entirely for the vast
    // majority of events — only cheer/subscribe/superchat/gift/donation ever move the total
    if (!FINANCIAL_EVENT_TYPES.has(event.type)) return;

    getTipCupConfig(db)
      .then(async (config) => {
        const units = extractUnits(event, config.conversionRates);
        if (units === null || units === 0) return;
        const periodKey = currentPeriodKey(config.resetPeriod, config.timezone);
        const total = await addUnits(db, periodKey, units);
        pushToOverlay('tip-cup', 'tip-cup.update', {
          total,
          goal: config.goalUnits,
          unitLabel: config.unitLabel,
        });
      })
      .catch((err) => log.error('tip-cup update failed', { error: err }));
  });

  subscribeToCommands(commandsSubscriber, (command) => {
    try {
      handleCommand(command);
    } catch (err) {
      log.error('command handling failed', { error: err });
    }
  });

  server.listen(PORT, () => {
    log.info(`listening on :${PORT} (HTTP + overlay WS at /overlays/<name>/ws)`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'overlays',
    server,
    onStop: [
      () => eventsSubscriber.unsubscribe(),
      () => commandsSubscriber.unsubscribe(),
      () => clearInterval(alertsGateTimer),
    ],
    redisClients: [eventsSubscriber, commandsSubscriber],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
