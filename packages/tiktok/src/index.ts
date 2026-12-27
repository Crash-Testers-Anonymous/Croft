import { createServer } from 'node:http';
import { closeDb, createDb, pingDb, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  createReadinessHandler,
  initOtel,
  initPyroscope,
  type ReadinessCheck,
  registerGracefulShutdown,
  STREAM_EVENTS_STREAM,
} from '@streamtool/shared';
import { Redis } from 'ioredis';
import { TikTokConnector } from './connector.js';

const log = createLogger('tiktok');
const PORT = Number(process.env.PORT ?? 4003);
const REDIS_URL = process.env.REDIS_URL;
/** How often to poll Postgres for a changed/newly-configured @username. */
const CONFIG_POLL_MS = Number(process.env.TIKTOK_CONFIG_POLL_MS ?? 30_000);

async function main() {
  await initOtel('tiktok');
  await initPyroscope('tiktok');
  const db = createDb();
  await waitForSchema(db);
  const connector = new TikTokConnector();

  // Dedicated connection for GET /ready's Redis ping, kept separate from the connector's own
  // (which only exists once connect() below succeeds) — undefined entirely when REDIS_URL isn't
  // set, since Redis is optional here (see the warning below), not a required dependency.
  const readinessRedis = REDIS_URL ? new Redis(REDIS_URL) : undefined;

  if (REDIS_URL) {
    try {
      await connector.connect({ db, redisUrl: REDIS_URL, configPollMs: CONFIG_POLL_MS });
      log.info('connected: watching platform_accounts for a configured @username');
    } catch (err) {
      log.error('failed to connect', { error: err });
    }
  } else {
    log.warn('REDIS_URL not set — service will not publish events.');
  }

  const readinessChecks: ReadinessCheck[] = [{ name: 'postgres', check: () => pingDb() }];
  if (readinessRedis) {
    readinessChecks.push({ name: 'redis', check: () => readinessRedis.ping() });
  }
  // Dependency-aware: fails (503) if Postgres or (when configured) Redis is unreachable. No
  // express here (bare http.createServer), so createReadinessHandler's res is adapted to the raw
  // http.ServerResponse below. See packages/shared/src/readiness.ts.
  const readyHandler = createReadinessHandler(readinessChecks);

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'tiktok',
          status: 'ok',
          eventsStream: STREAM_EVENTS_STREAM,
          connected: connector.isLiveConnected(),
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
    res.writeHead(404);
    res.end();
  });

  server.listen(PORT, () => {
    log.info(`listening on :${PORT}`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'tiktok',
    server,
    onStop: [() => connector.disconnect()],
    redisClients: readinessRedis ? [readinessRedis] : [],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
