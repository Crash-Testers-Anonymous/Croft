/**
 * Single HTTP server for every webhook receiver and generic-connection REST
 * endpoint. Each integration mounts its own router at /integrations/<name> —
 * this file stays generic over the integration list.
 */
import { type Database, pingDb } from '@streamtool/db';
import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  JSON_API_CSP,
  STREAM_EVENTS_STREAM,
  securityHeaders,
} from '@streamtool/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import { requireServiceToken } from './auth.js';
import { encryptFields, upsertIntegrationRow } from './config.js';
import { getActiveModules, type LoadedIntegration } from './registry.js';

const log = createLogger('integrations');

export function createHttpApp(
  integrations: LoadedIntegration[],
  db: Database,
  internalApiToken: string | undefined,
  redisPublisher: Redis,
): Express {
  const app = express();
  app.use(securityHeaders({ contentSecurityPolicy: JSON_API_CSP }));

  // Webhook signature checks (Patreon) need the raw body bytes, which
  // express.json() otherwise discards after parsing — capture them here so
  // every route can verify against the exact bytes the sender signed.
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: true }));

  app.get('/health', (_req, res) => {
    res.json({
      service: 'integrations',
      status: 'ok',
      eventsStream: STREAM_EVENTS_STREAM,
      integrations: integrations.map((i) => ({ name: i.name, enabled: i.enabled })),
    });
  });

  // Dependency-aware: fails (503) if Postgres or Redis is unreachable, so k8s stops routing
  // webhook deliveries and Dashboard config requests to a replica that can't actually process
  // them. See packages/shared/src/readiness.ts.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => redisPublisher.ping() },
    ]),
  );

  // Everything below is internal-only: config CRUD can rewrite any
  // integration's secrets, generic-connection instance CRUD is an SSRF
  // primitive, and the MIDI device listing enumerates host hardware. Every
  // integration's own registerRoutes() runs behind this too, except the
  // /webhook paths carved out in requireServiceToken (those authenticate
  // via their own per-integration secret instead, since the sender is a
  // third-party service, not us).
  app.use(requireServiceToken(internalApiToken));

  // Generic config CRUD, shared by every integration — the Dashboard reads
  // `configSchema` to render a form and PUTs back to this same route
  // regardless of which integration it's configuring. registry.ts's
  // watchForConfigChanges polls this same table and reloads the affected
  // integration within its poll interval — no restart needed.
  app.get('/integrations', (_req, res) => {
    res.json(
      getActiveModules().map((mod) => {
        const loaded = integrations.find((i) => i.name === mod.name);
        return {
          name: mod.name,
          configSchema: mod.configSchema,
          enabled: loaded?.enabled ?? false,
          connected: loaded?.instance.isConnected() ?? false,
          lastError: loaded?.instance.lastError?.() ?? null,
        };
      }),
    );
  });

  app.put(
    '/integrations/:name/config',
    asyncHandler(async (req, res) => {
      const mod = getActiveModules().find((m) => m.name === req.params.name);
      if (!mod) {
        res.status(404).json({ error: `unknown integration "${req.params.name}"` });
        return;
      }
      const { enabled, config } = req.body as {
        enabled?: boolean;
        config?: Record<string, unknown>;
      };
      await upsertIntegrationRow(db, mod.name, {
        enabled,
        config: encryptFields(config ?? {}, mod.secretFields ?? []),
      });
      res.json({ ok: true });
    }),
  );

  for (const integration of integrations) {
    if (!integration.instance.registerRoutes) continue;
    const router = express.Router();
    // Switched off means nothing comes in either. Read on each request: it can change at any time.
    router.use('/webhook', (_req, res, next) => {
      if (integration.enabled) next();
      else res.status(404).json({ error: `${integration.name} is switched off` });
    });
    integration.instance.registerRoutes(router);
    app.use(`/integrations/${integration.name}`, router);
  }

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without
  // this, an unhandled rejection from any route (including inside an
  // integration's own registerRoutes) would terminate the whole process.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error('http request failed', { error: err instanceof Error ? err.message : err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
