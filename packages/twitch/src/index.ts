import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { createApiClient, loadAccount } from './auth.js';
import { TwitchConnector } from './connector.js';
import { createHttpApp } from './http.js';

const PORT = Number(process.env.PORT ?? 4001);
const REDIS_URL = process.env.REDIS_URL;

async function main() {
  const db = createDb();
  const connector = new TwitchConnector();

  const streamerAccount = await loadAccount(db, 'streamer');
  const streamerApi = streamerAccount ? await createApiClient(db, 'streamer') : null;

  if (streamerAccount?.externalUserId && REDIS_URL) {
    try {
      await connector.connect({ db, redisUrl: REDIS_URL });
      console.log('[twitch] connected: EventSub + chat + command dispatch live');
    } catch (err) {
      console.error('[twitch] failed to connect:', err);
    }
  } else {
    console.warn(
      '[twitch] no streamer account connected yet — connect one via the Dashboard. HTTP API still serving.',
    );
  }

  const app = createHttpApp({
    db,
    broadcasterId: streamerAccount?.externalUserId ?? '',
    streamerApi,
  });
  const server = createServer(app);
  server.listen(PORT, () => {
    console.log(`[twitch] listening on :${PORT}`);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      await connector.disconnect();
      server.close(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error('[twitch] fatal error during startup:', err);
  process.exit(1);
});
