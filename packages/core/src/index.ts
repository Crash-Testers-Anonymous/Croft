import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { type ExecutorDeps, handleInboundEvent } from './executor.js';
import { createHttpApp } from './http.js';
import { registerBuiltinSteps } from './plugins/builtin.js';
import { registerDispatchSteps } from './plugins/dispatch.js';
import { createRedisClients, subscribeToEvents } from './redis.js';
import * as repo from './repo.js';
import { startScheduledTriggerLoop, startWatchTimeLoop } from './scheduler.js';
import { broadcastEvent, broadcastRaw, createWsServer } from './ws.js';

const PORT = Number(process.env.PORT ?? 4000);
const WS_AUTH_TOKEN = process.env.CORE_WS_TOKEN; // unset = no auth required, fine for local dev

async function main() {
  const db = createDb();
  const { publisher, subscriber } = createRedisClients();
  const deps: ExecutorDeps = { db, publisher };

  registerDispatchSteps(publisher);
  registerBuiltinSteps({ db, publisher, wsBroadcast: broadcastRaw });

  const app = createHttpApp(deps);
  const server = createServer(app);
  createWsServer(server, deps, WS_AUTH_TOKEN);

  // Reload enabled actions on every inbound event rather than caching — simplest
  // way to stay correct with REST-driven action/trigger edits. Revisit with a
  // cache + invalidation-on-write if this becomes a bottleneck at scale.
  subscribeToEvents(subscriber, async (event) => {
    broadcastEvent(event);
    try {
      const loadedActions = await repo.loadEnabledEventActions(db);
      await handleInboundEvent(event, loadedActions, deps);
    } catch (err) {
      console.error('[core] error handling inbound event:', err);
    }
  });

  startScheduledTriggerLoop(deps);
  startWatchTimeLoop(deps);

  server.listen(PORT, () => {
    console.log(`[core] listening on :${PORT} (HTTP + WS at /ws)`);
  });
}

main().catch((err) => {
  console.error('[core] fatal error during startup:', err);
  process.exit(1);
});
