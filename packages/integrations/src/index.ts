import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { Redis } from 'ioredis';
import { subscribeToCommands } from './commands.js';
import { createHttpApp } from './http.js';
import { loadIntegrations } from './registry.js';

const PORT = Number(process.env.PORT ?? 4004);
const REDIS_URL = process.env.REDIS_URL;

async function main() {
  const db = createDb();

  if (!REDIS_URL) {
    console.warn(
      '[integrations] REDIS_URL not set — events cannot publish, commands cannot dispatch.',
    );
  }
  const publisher = new Redis(REDIS_URL ?? 'redis://localhost:6379');
  const subscriber = new Redis(REDIS_URL ?? 'redis://localhost:6379');

  const integrations = await loadIntegrations(db, publisher);
  subscribeToCommands(subscriber, integrations);

  const app = createHttpApp(integrations, db);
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
