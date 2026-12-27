import { createServer } from 'node:http';
import path from 'node:path';
import { closeDb, createDb, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  initPyroscope,
  registerGracefulShutdown,
} from '@streamtool/shared';
import { Redis } from 'ioredis';
import { subscribeToCommands } from './commands.js';
import { serveGameConsoles } from './game-console.js';
import { createHttpApp } from './http.js';
import { loadIntegrations, watchForConfigChanges } from './registry.js';
import { startSocial } from './social/runtime.js';

const log = createLogger('integrations');
const PORT = Number(process.env.PORT ?? 4004);
// A dedicated volume, NOT core's plugins/ — see user-integrations.ts for why the two are kept
// separate (action-step plugins vs. whole integration modules are different enough extension
// points that sharing one directory would just be confusing).
const USER_INTEGRATIONS_DIR =
  process.env.USER_INTEGRATIONS_DIR ?? path.join(process.cwd(), 'user-integrations');
const REDIS_URL = process.env.REDIS_URL;
// Same SERVICE_TOKEN every other service's HTTP API requires — see packages/shared/src/http-auth.ts.
// This service's own auth.ts is used instead of that shared middleware because its public-path
// carve-out needs a regex (webhook routes are named per-integration: /integrations/<name>/webhook),
// not the shared middleware's exact-path allowlist.
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;

async function main() {
  await initOtel('integrations');
  await initPyroscope('integrations');
  if (!REDIS_URL) {
    // A silent localhost fallback here would mask a config error as an
    // infinite, silent reconnect loop in a container where localhost is
    // never right — fail fast instead, same as packages/core/src/redis.ts.
    throw new Error('REDIS_URL is not set.');
  }
  if (!SERVICE_TOKEN) {
    log.warn('SERVICE_TOKEN not set — every non-webhook route will return 503 until it is.');
  }

  const db = createDb();
  await waitForSchema(db);
  const publisher = new Redis(REDIS_URL);
  const subscriber = new Redis(REDIS_URL);

  const integrations = await loadIntegrations(db, publisher, USER_INTEGRATIONS_DIR);
  subscribeToCommands(subscriber, integrations, publisher);
  serveGameConsoles(subscriber, publisher, integrations);
  const stopConfigWatch = watchForConfigChanges(db, integrations);
  const stopSocial = startSocial(db, integrations);

  const app = createHttpApp(integrations, db, SERVICE_TOKEN, publisher);
  const server = createServer(app);
  server.listen(PORT, () => {
    const enabledCount = integrations.filter((i) => i.enabled).length;
    log.info(
      `listening on :${PORT} (${enabledCount}/${integrations.length} integrations enabled)`,
      { port: PORT, enabledCount, totalCount: integrations.length },
    );
  });

  registerGracefulShutdown({
    serviceName: 'integrations',
    server,
    onStop: [
      () => stopConfigWatch(),
      () => stopSocial(),
      () => Promise.all(integrations.map((i) => i.instance.disable().catch(() => undefined))),
    ],
    redisClients: [publisher, subscriber],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
