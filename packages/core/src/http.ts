/**
 * core's REST API entrypoint — middleware setup + health/readiness + wiring every domain's
 * routes (see routes/*.ts). Used to be one 768-line file with all 49 routes inline; split by
 * domain (R7 in the engineering review of 2026-08-07's Recommended Refactors — "49 routes in
 * one file is the main cohesion problem in core") into packages/core/src/routes/*.ts, each
 * exporting a `registerXRoutes(app, deps)` function called below. Every handler is unchanged
 * from before the split — this was a pure relocation, not a rewrite; see each routes/*.ts file's
 * own doc comment and git history if you need to diff against the pre-split version.
 */
import { pingDb } from '@streamtool/db';
import {
  createLogger,
  createReadinessHandler,
  intEnv,
  JSON_API_CSP,
  redisRateLimit,
  requireServiceToken,
  resolveServiceToken,
  securityHeaders,
} from '@streamtool/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { ExecutorDeps } from './executor.js';
import { registerActionRoutes } from './routes/actions.js';
import { registerChatFeatureRoutes } from './routes/chat-features.js';
import { registerCounterRoutes } from './routes/counters.js';
import { registerGameEffectRoutes } from './routes/game-effects.js';
import { registerGameRoutes } from './routes/games.js';
import { registerLoyaltyRoutes } from './routes/loyalty.js';
import { registerMiscRoutes } from './routes/misc.js';
import { registerQueueRoutes } from './routes/queue.js';
import { registerRafflesAndPollsRoutes } from './routes/raffles-polls.js';
import { registerRunRoutes } from './routes/runs.js';
import { registerScreenGameRoutes } from './routes/screen-games.js';
import { registerSongQueueRoutes } from './routes/songqueue.js';
import { registerStreamRoutes } from './routes/stream.js';
import { registerTwitchToolRoutes } from './routes/twitch-tools.js';
import { registerVariableRoutes } from './routes/variables.js';
import { registerVoiceRoutes } from './routes/voice.js';
import type { TwitchToolsService } from './twitch-tools/index.js';

const log = createLogger('core');

// H6 in the engineering review: live-verified 300 concurrent authenticated requests to
// /commands all returned 200 with no throttling — one buggy integration or a leaked SERVICE_TOKEN
// could saturate the only service holding business logic. /health and /ready are NOT behind this
// (added after requireServiceToken below, same as that middleware's own public-paths exemption)
// — throttling health checks would cause false unready states, same reasoning H6 itself notes
// for why public-api's limiter already exempts them.
const RATE_LIMIT_WINDOW_MS = intEnv('CORE_RATE_LIMIT_WINDOW_MS', 60_000);
const RATE_LIMIT_MAX = intEnv('CORE_RATE_LIMIT_MAX', 600);

export function createHttpApp(deps: ExecutorDeps, twitchTools?: TwitchToolsService): Express {
  const app = express();
  app.use(securityHeaders({ contentSecurityPolicy: JSON_API_CSP }));
  app.use(requireServiceToken(resolveServiceToken(), { serviceName: 'core' }));
  app.use(
    redisRateLimit({
      redis: deps.publisher,
      windowMs: RATE_LIMIT_WINDOW_MS,
      max: RATE_LIMIT_MAX,
      keyPrefix: 'streamtool:ratelimit:core',
      logger: log,
    }),
  );
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'core', status: 'ok' }));

  // Dependency-aware: unlike /health, this fails (503) if Postgres or Redis is unreachable, so
  // k8s stops routing traffic to a replica that's up but can't actually process events or serve
  // most routes. See packages/shared/src/readiness.ts and the Helm chart's readinessProbe.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => deps.publisher.ping() },
    ]),
  );

  registerActionRoutes(app, deps);
  registerMiscRoutes(app, deps);
  registerStreamRoutes(app, deps);
  registerVariableRoutes(app, deps);
  registerLoyaltyRoutes(app, deps);
  registerCounterRoutes(app, deps);
  registerSongQueueRoutes(app, deps);
  registerRafflesAndPollsRoutes(app, deps);
  registerQueueRoutes(app, deps);
  registerRunRoutes(app, deps);
  registerGameEffectRoutes(app, deps);
  registerScreenGameRoutes(app, deps);
  registerVoiceRoutes(app, deps);
  registerGameRoutes(app, deps);
  if (twitchTools) registerTwitchToolRoutes(app, twitchTools);
  registerChatFeatureRoutes(app, deps);

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this, an unhandled
  // rejection from any route above would terminate the process (see packages/twitch/src/http.ts).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error('http request failed', { error: err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
