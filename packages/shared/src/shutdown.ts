/**
 * Shared SIGTERM/SIGINT handling for backend services.
 *
 * Before this, each service's index.ts hand-rolled its own
 * `for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, ...)` block — inconsistently:
 * some closed Redis, most didn't touch the Postgres pool at all, none had a hard deadline, and
 * none stopped background schedulers/pollers before the process exited out from under them
 * mid-tick. A rolling deploy (or `kubectl rollout restart`) sends SIGTERM and then SIGKILLs
 * whatever's left after the pod's terminationGracePeriod — without this, in-flight actions,
 * webhook deliveries, or WebSocket sends could be cut off mid-request.
 *
 * On signal:
 *   1. Stop accepting new HTTP connections immediately (`server.close()`'s synchronous effect).
 *   2. Run every registered `onStop` hook — stop schedulers/pollers, disconnect platform
 *      connectors, etc. These run while the server drains, not after, since there's no reason a
 *      polling loop needs to wait on in-flight HTTP requests.
 *   3. Wait for the server to finish draining in-flight requests.
 *   4. Close Redis/Postgres clients.
 *   5. Exit 0 — or exit 1 immediately if any step past 1-2 throws, or if the whole sequence
 *      hasn't finished within `deadlineMs` of the signal (a stuck close() shouldn't turn a
 *      rolling deploy into a hung pod k8s has to SIGKILL anyway).
 */
import type { Server } from 'node:http';
import { createLogger, flushErrorSink } from './logger.js';

export interface RedisLike {
  quit: () => Promise<unknown>;
}

export interface PgPoolLike {
  end: () => Promise<unknown>;
}

export interface ShutdownOptions {
  serviceName: string;
  server: Server;
  /** Run while the HTTP server drains — clearInterval on a scheduler loop, connector.disconnect(),
   * etc. Errors are logged, not fatal: one failing hook shouldn't skip closing Redis/Postgres.
   * Return value (if any) is ignored — only whether/when the returned promise settles matters. */
  onStop?: Array<() => unknown>;
  /** ioredis clients (or anything shaped like one) to `.quit()` once the server has drained. */
  redisClients?: RedisLike[];
  /** The pg Pool (or anything shaped like one) to `.end()` last, once nothing else needs it. */
  pgPool?: PgPoolLike;
  /** Hard deadline in ms from receiving the signal to forced exit. Default 10s: long enough for
   * an in-flight action/webhook/TTS item to finish, short enough not to stall a rolling deploy. */
  deadlineMs?: number;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

/** Registers SIGTERM/SIGINT handlers that perform the shutdown sequence described above. Call
 * once per process, after the HTTP server is listening. */
export function registerGracefulShutdown(opts: ShutdownOptions): void {
  const { serviceName, server, onStop = [], redisClients = [], pgPool, deadlineMs = 10_000 } = opts;
  const log = createLogger(serviceName);
  let shuttingDown = false;

  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('received signal, shutting down gracefully', { signal, deadlineMs });

    // Belt-and-braces against any step below hanging forever — server.close()'s drain, a stuck
    // Redis QUIT, or an onStop hook that never resolves.
    const forceExitTimer = setTimeout(() => {
      log.error('graceful shutdown deadline exceeded — forcing exit', { deadlineMs });
      void flushErrorSink().finally(() => process.exit(1));
    }, deadlineMs);
    forceExitTimer.unref();

    try {
      // Stops accepting new connections immediately; the returned promise resolves once
      // existing (keep-alive) connections finish draining.
      const drained = closeServer(server);

      await Promise.all(
        onStop.map((stop) =>
          Promise.resolve()
            .then(stop)
            .catch((err) => log.error('error in shutdown hook', { error: err })),
        ),
      );

      await drained;

      await Promise.all(
        redisClients.map((r) =>
          r.quit().catch((err) => log.error('error closing redis client', { error: err })),
        ),
      );

      if (pgPool) {
        await pgPool.end().catch((err) => log.error('error closing postgres pool', { error: err }));
      }

      clearTimeout(forceExitTimer);
      log.info('shutdown complete');
      await flushErrorSink();
      process.exit(0);
    } catch (err) {
      clearTimeout(forceExitTimer);
      log.error('error during shutdown', { error: err });
      await flushErrorSink();
      process.exit(1);
    }
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      void shutdown(signal);
    });
  }
}
