import { createServer } from 'node:http';
import { closeDb, createDb, pingDb, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  createReadinessHandler,
  flushErrorSink,
  initOtel,
  initPyroscope,
  registerGracefulShutdown,
  STREAM_EVENTS_STREAM,
} from '@streamtool/shared';
import { initErrorReporting } from '@streamtool/shared/errreport';
import { Redis } from 'ioredis';
import { PORT } from './config.js';
import { YoutubeConnector } from './connector.js';
import { YOUTUBE_SETUP_DOCS } from './setup-docs.js';

const log = createLogger('youtube');
const REDIS_URL = process.env.REDIS_URL;

async function main() {
  initErrorReporting({ component: 'youtube' });
  await initOtel('youtube');
  await initPyroscope('youtube');
  if (!REDIS_URL) throw new Error('REDIS_URL is not set.');

  const db = createDb();
  await waitForSchema(db);
  const connector = new YoutubeConnector();
  // Dedicated connection for GET /ready's Redis ping — the connector's own publisher/subscriber
  // only exist once a streamer account is connected (see connector.ts), but Redis is a required
  // dependency of this process from startup (REDIS_URL is required above) regardless of whether
  // an account has been connected yet.
  const readinessRedis = new Redis(REDIS_URL);

  await connector.connect({ db, redisUrl: REDIS_URL });

  // Dependency-aware: fails (503) if Postgres or Redis is unreachable. No express here (this
  // service uses a bare http.createServer), so createReadinessHandler's res is adapted to the
  // raw http.ServerResponse below instead. See packages/shared/src/readiness.ts.
  const readyHandler = createReadinessHandler([
    { name: 'postgres', check: () => pingDb() },
    { name: 'redis', check: () => readinessRedis.ping() },
  ]);

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'youtube',
          status: 'ok',
          eventsStream: STREAM_EVENTS_STREAM,
          connected: connector.isConnected(),
          accountsConnected: connector.accountRoles,
          live: connector.isLive,
          liveChatId: connector.liveChatId,
        }),
      );
      return;
    }
    if (req.url === '/ready') {
      void readyHandler(req, {
        status(code: number) {
          res.statusCode = code;
          return this;
        },
        json(body: unknown) {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(body));
          return this;
        },
      });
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
    log.info(`listening on :${PORT}`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'youtube',
    server,
    onStop: [() => connector.disconnect()],
    redisClients: [readinessRedis],
    pgPool: { end: closeDb },
  });
}

main().catch(async (err) => {
  log.error('fatal error during startup', { error: err });
  await flushErrorSink();
  process.exit(1);
});
