import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import { ConnectionManager } from './connection-manager.js';
import { LiveConnectorAdapter } from './live-connector-adapter.js';
import { createPublisher } from './redis.js';
import { loadTikTokAccount } from './repo.js';

const PORT = Number(process.env.PORT ?? 4003);
/** How often to poll Postgres for a changed/newly-configured @username. */
const CONFIG_POLL_MS = Number(process.env.TIKTOK_CONFIG_POLL_MS ?? 30_000);

async function main() {
  const db = createDb();
  const publisher = createPublisher();

  let manager: ConnectionManager | null = null;

  async function syncConfig() {
    const account = await loadTikTokAccount(db);
    if (!account) {
      if (manager) {
        console.log('[tiktok] platform account removed — disconnecting');
        await manager.stop();
        manager = null;
      }
      return;
    }

    if (!manager) {
      console.log(`[tiktok] connecting to @${account.username}`);
      manager = new ConnectionManager(
        new LiveConnectorAdapter(),
        publisher,
        account.username,
        account.sessionId,
      );
      await manager.start();
      return;
    }

    await manager.updateConfig(account.username, account.sessionId);
  }

  await syncConfig().catch((err) => console.error('[tiktok] initial config sync failed:', err));
  setInterval(() => {
    syncConfig().catch((err) => console.error('[tiktok] config sync failed:', err));
  }, CONFIG_POLL_MS).unref();

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'tiktok',
          status: 'ok',
          eventsChannel: STREAM_EVENTS_CHANNEL,
          connected: manager?.isConnected() ?? false,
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
}

main().catch((err) => {
  console.error('[tiktok] fatal error during startup:', err);
  process.exit(1);
});
