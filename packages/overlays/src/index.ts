import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import type { OutboundCommand } from '@streamtool/shared';
import { PORT } from './config.js';
import { startUserOverlayDiscovery } from './discovery.js';
import { createHttpApp } from './http.js';
import { createRedisClients, subscribeToCommands, subscribeToEvents } from './redis.js';
import { BUILTIN_OVERLAY_NAMES } from './registry.js';
import {
  addUnits,
  currentPeriodKey,
  extractUnits,
  getTipCupConfig,
  markSessionStart,
} from './tip-cup.js';
import { broadcastStreamEvent, createOverlayWsServer, pushToOverlay } from './ws-server.js';

async function handleOverlayTriggerCommand(command: OutboundCommand): Promise<void> {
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

async function main() {
  const db = createDb();
  const { eventsSubscriber, commandsSubscriber } = createRedisClients();

  markSessionStart();
  await startUserOverlayDiscovery(db);

  const app = createHttpApp(db);
  const server = createServer(app);
  createOverlayWsServer(server);

  subscribeToEvents(eventsSubscriber, (event) => {
    broadcastStreamEvent(event);

    getTipCupConfig(db)
      .then(async (config) => {
        const units = extractUnits(event, config.conversionRates);
        if (units === null || units === 0) return;
        const periodKey = currentPeriodKey(config.resetPeriod);
        const total = await addUnits(db, periodKey, units);
        pushToOverlay('tip-cup', 'tip-cup.update', {
          total,
          goal: config.goalUnits,
          unitLabel: config.unitLabel,
        });
      })
      .catch((err) => console.error('[overlays] tip-cup update failed:', err));
  });

  subscribeToCommands(commandsSubscriber, (command) => {
    if (command.type !== 'overlay.trigger') return;
    handleOverlayTriggerCommand(command).catch((err) =>
      console.error('[overlays] overlay.trigger handling failed:', err),
    );
  });

  server.listen(PORT, () => {
    console.log(`[overlays] listening on :${PORT} (HTTP + overlay WS at /overlays/<name>/ws)`);
  });
}

main().catch((err) => {
  console.error('[overlays] fatal error during startup:', err);
  process.exit(1);
});
