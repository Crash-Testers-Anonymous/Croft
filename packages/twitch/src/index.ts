import { createServer } from 'node:http';
import { closeDb, createDb } from '@streamtool/db';
import { createLogger, initOtel, registerGracefulShutdown } from '@streamtool/shared';
import { ApiClient } from '@twurple/api';
import { buildAuth } from './auth.js';
import { TwitchConnector } from './connector.js';
import { createHttpApp } from './http.js';

const PORT = Number(process.env.PORT ?? 4001);
const REDIS_URL = process.env.REDIS_URL;
const log = createLogger('twitch');

async function main() {
  await initOtel('twitch');
  const db = createDb();
  const connector = new TwitchConnector();

  const auth = await buildAuth(db);
  const apiClient = auth ? new ApiClient({ authProvider: auth.authProvider }) : null;

  if (auth && REDIS_URL) {
    try {
      await connector.connect({ db, redisUrl: REDIS_URL });
      log.info('connected: EventSub + chat + command dispatch live');
    } catch (err) {
      log.error('failed to connect', { error: err });
    }
  } else {
    log.warn(
      'no streamer account connected yet — connect one via the Dashboard. HTTP API still serving.',
    );
  }

  const app = createHttpApp({
    db,
    broadcasterId: auth?.streamerUserId ?? '',
    api: apiClient,
  });
  const server = createServer(app);
  server.listen(PORT, () => {
    log.info(`listening on :${PORT}`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'twitch',
    server,
    onStop: [() => connector.disconnect()],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
