import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import { TikTokConnector } from './connector.js';

const PORT = Number(process.env.PORT ?? 4003);
const REDIS_URL = process.env.REDIS_URL;
/** How often to poll Postgres for a changed/newly-configured @username. */
const CONFIG_POLL_MS = Number(process.env.TIKTOK_CONFIG_POLL_MS ?? 30_000);

async function main() {
  const db = createDb();
  const connector = new TikTokConnector();

  if (REDIS_URL) {
    try {
      await connector.connect({ db, redisUrl: REDIS_URL, configPollMs: CONFIG_POLL_MS });
      console.log('[tiktok] connected: watching platform_accounts for a configured @username');
    } catch (err) {
      console.error('[tiktok] failed to connect:', err);
    }
  } else {
    console.warn('[tiktok] REDIS_URL not set — service will not publish events.');
  }

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'tiktok',
          status: 'ok',
          eventsChannel: STREAM_EVENTS_CHANNEL,
          connected: connector.isLiveConnected(),
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(PORT, () => {
    console.log(`[tiktok] listening on :${PORT}`);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      await connector.disconnect();
      server.close(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error('[tiktok] fatal error during startup:', err);
  process.exit(1);
});
