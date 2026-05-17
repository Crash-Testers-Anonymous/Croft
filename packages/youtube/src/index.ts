import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import { PORT } from './config.js';
import { YoutubeConnector } from './connector.js';
import { YOUTUBE_SETUP_DOCS } from './setup-docs.js';

const REDIS_URL = process.env.REDIS_URL;

async function main() {
  if (!REDIS_URL) throw new Error('REDIS_URL is not set.');

  const db = createDb();
  const connector = new YoutubeConnector();

  try {
    await connector.connect({ db, redisUrl: REDIS_URL });
    if (connector.isConnected()) {
      console.log('[youtube] connected: Live Chat polling + command dispatch live');
    }
  } catch (err) {
    console.error('[youtube] failed to connect:', err);
  }

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'youtube',
          status: 'ok',
          eventsChannel: STREAM_EVENTS_CHANNEL,
          connected: connector.isConnected(),
          accountsConnected: connector.accountRoles,
          live: connector.isLive,
          liveChatId: connector.liveChatId,
        }),
      );
      return;
    }
    if (req.url === '/setup') {
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
      res.end(YOUTUBE_SETUP_DOCS);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(PORT, () => {
    console.log(`[youtube] listening on :${PORT}`);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      await connector.disconnect();
      server.close(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error('[youtube] fatal error during startup:', err);
  process.exit(1);
});
