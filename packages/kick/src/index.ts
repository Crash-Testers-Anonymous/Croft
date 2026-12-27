import { createServer } from 'node:http';
import { closeDb, createDb, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  initPyroscope,
  registerGracefulShutdown,
} from '@streamtool/shared';
import { Redis } from 'ioredis';
import { KickConnector } from './connector.js';
import { createHttpApp } from './http.js';

const PORT = Number(process.env.PORT ?? 4009);
const REDIS_URL = process.env.REDIS_URL;
const log = createLogger('kick');

async function main() {
  await initOtel('kick');
  await initPyroscope('kick');
  const db = createDb();
  await waitForSchema(db);
  const connector = new KickConnector();

  if (!REDIS_URL) {
    log.error('REDIS_URL not set — kick service cannot publish events or dispatch commands.');
    process.exit(1);
  }

  const publisher = new Redis(REDIS_URL);

  await connector.connect({ db, redisUrl: REDIS_URL });

  const app = createHttpApp({ publisher });
  const server = createServer(app);
  server.listen(PORT, () => {
    log.info(`listening on :${PORT}`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'kick',
    server,
    onStop: [() => connector.disconnect()],
    redisClients: [publisher],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
