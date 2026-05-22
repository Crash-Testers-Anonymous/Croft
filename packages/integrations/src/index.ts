import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { Redis } from 'ioredis';
import { subscribeToCommands } from './commands.js';
import { createHttpApp } from './http.js';
import { loadIntegrations } from './registry.js';

const PORT = Number(process.env.PORT ?? 4004);
const REDIS_URL = process.env.REDIS_URL;
const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN;

async function main() {
  if (!REDIS_URL) {
    // A silent localhost fallback here would mask a config error as an
    // infinite, silent reconnect loop in a container where localhost is
    // never right — fail fast instead, same as packages/core/src/redis.ts.
    throw new Error('REDIS_URL is not set.');
  }
  if (!INTERNAL_API_TOKEN) {
    console.warn(
      '[integrations] INTERNAL_API_TOKEN not set — every non-webhook route will return 503 until it is.',
    );
  }

  const db = createDb();
  const publisher = new Redis(REDIS_URL);
  const subscriber = new Redis(REDIS_URL);

  const integrations = await loadIntegrations(db, publisher);
  subscribeToCommands(subscriber, integrations);

  const app = createHttpApp(integrations, db, INTERNAL_API_TOKEN);
  const server = createServer(app);
  server.listen(PORT, () => {
    console.log(
      `[integrations] listening on :${PORT} (${integrations.filter((i) => i.enabled).length}/${integrations.length} integrations enabled)`,
    );
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      await Promise.all(integrations.map((i) => i.instance.disable().catch(() => undefined)));
      publisher.disconnect();
      subscriber.disconnect();
      server.close(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error('[integrations] fatal error during startup:', err);
  process.exit(1);
});
