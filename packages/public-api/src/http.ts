import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  securityHeaders,
} from '@streamtool/shared';
import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { config } from './config.js';
import { CoreApiError, coreApi } from './coreClient.js';
import { registerGameEffectRoutes } from './gameEffects.js';
import { requireViewer, resolveViewer } from './identity.js';
import { publicViewer, type StoredViewer, withoutEmails } from './publicIds.js';
import { rateLimit } from './rateLimit.js';
import { logout, twitchCallback, twitchLogin } from './twitchOAuth.js';

const log = createLogger('public-api');

function cors(req: Request, res: Response, next: NextFunction): void {
  const origin = req.header('origin');
  // Fail closed: an empty PUBLIC_API_ORIGINS means no cross-origin credentialed request is
  // allowed, not "allow everything" — this endpoint issues session cookies, so reflecting any
  // Origin back with allow-credentials:true would be a permissive-by-default CORS hole.
  if (origin && config.publicOrigins.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    res.setHeader('access-control-allow-credentials', 'true');
  }
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type,authorization');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

/**
 * A Twitch Extension panel loads this API's frontend inside an iframe on twitch.tv /
 * ext-twitch.tv — without an explicit frame-ancestors allowance, browsers block that by default
 * once any framing policy is set. Configurable off for deployments that don't want iframe embeds
 * at all.
 */
function frameAncestors(_req: Request, res: Response, next: NextFunction): void {
  if (config.allowTwitchExtensionFraming) {
    res.setHeader(
      'content-security-policy',
      "frame-ancestors https://*.twitch.tv https://*.ext-twitch.tv 'self'",
    );
  } else {
    res.setHeader('content-security-policy', "frame-ancestors 'none'");
  }
  next();
}

interface SongRequest {
  id: number;
  query: string;
  status: string;
  createdAt: string;
}

export function createHttpApp(): Express {
  const app = express();
  app.set('json replacer', withoutEmails);
  app.set('trust proxy', process.env.TRUST_PROXY === 'true');
  // No contentSecurityPolicy/frameOptions here — this service already sets its own deliberate
  // frame-ancestors CSP (frameAncestors below, conditional on allowTwitchExtensionFraming); a
  // blanket X-Frame-Options: DENY would conflict with that in browsers that respect
  // X-Frame-Options over CSP frame-ancestors.
  app.use(securityHeaders({ frameOptions: false }));
  app.use(cors);
  app.use(frameAncestors);
  app.use(express.json());
  app.use(cookieParser());

  app.get('/health', (_req, res) => res.json({ service: 'public-api', status: 'ok' }));

  // Dependency-aware: this service has no Postgres/Redis of its own (see config.ts) — its one
  // required dependency is core's internal REST API, so /ready fails (503) when core can't be
  // reached. See packages/shared/src/readiness.ts.
  app.get('/ready', createReadinessHandler([{ name: 'core', check: () => coreApi.ping() }]));

  app.use(rateLimit);
  app.use(resolveViewer);

  // --- Viewer identity ---

  app.get('/auth/twitch/login', twitchLogin);
  app.get('/auth/twitch/callback', asyncHandler(twitchCallback));
  app.post('/auth/logout', logout);

  app.get('/me', (req, res) => {
    if (!req.viewer) {
      res.status(401).json({ error: 'Not signed in.' });
      return;
    }
    res.json(req.viewer);
  });

  // --- Public reads ---

  app.get(
    '/leaderboard',
    asyncHandler(async (req, res) => {
      const limit = Math.min(Number(req.query.limit ?? 10), 100);
      const rows = (await coreApi.getLeaderboard(limit)) as (StoredViewer & { balance: number })[];
      res.json(rows.map((r) => ({ ...publicViewer(r), balance: r.balance })));
    }),
  );

  app.get(
    '/store',
    asyncHandler(async (_req, res) => {
      res.json(await coreApi.getStore());
    }),
  );

  app.get(
    '/songqueue',
    asyncHandler(async (_req, res) => {
      const rows = (await coreApi.getSongQueue()) as (StoredViewer & SongRequest)[];
      res.json(
        rows.map(({ id, query, status, createdAt, ...viewer }) => ({
          id,
          query,
          status,
          createdAt,
          requestedBy: publicViewer(viewer),
        })),
      );
    }),
  );

  // Unauthenticated, like /leaderboard, /store, and /songqueue above — public-api's whole
  // purpose is being the one internet-facing, unauthenticated-read service, so a streamer can
  // build their own website and fetch this to show their command list. Descriptions are plain
  // text only (no markdown/rich-text editor exists for them — see packages/db/src/schema.ts),
  // so there's nothing to escape/sanitize here beyond what core already stores.
  // /chat-commands is the same list for an address shared with the dashboard, whose Commands page
  // is /commands. core leaves out what a viewer cannot use (publicCommands in core's commands.ts).
  app.get(
    ['/commands', '/chat-commands'],
    asyncHandler(async (_req, res) => {
      res.json(await coreApi.getCommands());
    }),
  );

  // --- Viewer-personalized endpoints ---

  app.get(
    '/me/points',
    requireViewer,
    asyncHandler(async (req, res) => {
      const viewer = req.viewer!;
      res.json(await coreApi.getBalance(viewer.platform, viewer.userId));
    }),
  );

  app.get(
    '/me/history',
    requireViewer,
    asyncHandler(async (req, res) => {
      const viewer = req.viewer!;
      const limit = Math.min(Number(req.query.limit ?? 25), 100);
      res.json(await coreApi.getHistory(viewer.platform, viewer.userId, limit));
    }),
  );

  app.post(
    '/store/:itemId/redeem',
    requireViewer,
    asyncHandler(async (req, res) => {
      const viewer = req.viewer!;
      const itemId = Number(req.params.itemId);
      if (!Number.isInteger(itemId)) {
        res.status(400).json({ ok: false, error: 'Invalid item id.' });
        return;
      }
      const result = await coreApi.redeem(itemId, viewer.platform, viewer.userId, viewer.username);
      res.status(result.ok ? 200 : 400).json(result);
    }),
  );

  app.post(
    '/songqueue',
    requireViewer,
    asyncHandler(async (req, res) => {
      const viewer = req.viewer!;
      const query = req.body?.query;
      if (typeof query !== 'string' || query.trim().length === 0 || query.length > 500) {
        res.status(400).json({ ok: false, error: 'A non-empty query is required.' });
        return;
      }
      const result = await coreApi.submitSongRequest(
        viewer.platform,
        viewer.userId,
        viewer.username,
        query.trim(),
      );
      res.status(result.ok ? 201 : 400).json(result);
    }),
  );

  registerGameEffectRoutes(app);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof CoreApiError) {
      log.error('core request failed', { status: err.status, body: err.body });
      res.status(502).json({ error: 'Upstream (core) request failed.' });
      return;
    }
    log.error('http request failed', { error: err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
