import { createServer } from 'node:http';
import { closeDb, createDb, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  flushErrorSink,
  initOtel,
  initPyroscope,
  registerGracefulShutdown,
} from '@streamtool/shared';
import { initErrorReporting } from '@streamtool/shared/errreport';
import { ApiClient } from '@twurple/api';
import { TwitchConnector } from './connector.js';
import { createHttpApp, type HttpDeps } from './http.js';

const PORT = Number(process.env.PORT ?? 4001);
const REDIS_URL = process.env.REDIS_URL;
const log = createLogger('twitch');

async function main() {
  initErrorReporting({ component: 'twitch' });
  await initOtel('twitch');
  await initPyroscope('twitch');
  const db = createDb();
  await waitForSchema(db);
  const connector = new TwitchConnector();

  // Mutated in place by onAuthChange below as the connector's own periodic Postgres poll picks
  // up a newly-connected/changed/removed streamer account — createHttpApp's route handlers read
  // deps.api/deps.broadcasterId fresh on every request (never destructured into local consts), so
  // updating this same object is all that's needed to keep the rewards HTTP API in sync without a
  // second poll loop here.
  const deps: HttpDeps = { db, broadcasterId: '', api: null };

  if (REDIS_URL) {
    await connector.connect({
      db,
      redisUrl: REDIS_URL,
      onAuthChange: (auth) => {
        deps.api = auth ? new ApiClient({ authProvider: auth.authProvider }) : null;
        deps.broadcasterId = auth?.streamerUserId ?? '';
        deps.moderatorId = auth?.botUserId ?? auth?.streamerUserId;
      },
    });
  } else {
    log.warn('REDIS_URL not set — service will not publish events.');
  }

  const app = createHttpApp(deps);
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

main().catch(async (err) => {
  log.error('fatal error during startup', { error: err });
  await flushErrorSink();
  process.exit(1);
});
