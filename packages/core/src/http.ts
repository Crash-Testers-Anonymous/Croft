import { randomUUID } from 'node:crypto';
import { actionSteps, actions, pingDb, plugins, scheduledTriggers, triggers } from '@streamtool/db';
import {
  createReadinessHandler,
  requireServiceToken,
  resolveServiceToken,
  type StreamEvent,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { findDangerousRegexPatterns } from './conditions.js';
import { type ExecutorDeps, runActionById } from './executor.js';
import { listActionStepManifests } from './plugins/registry.js';
import { publishActionsChanged, tryAcquireCooldown } from './redis.js';
import * as repo from './repo.js';
import { invalidateActionCache } from './repo.js';

// Express 4 doesn't forward rejected promises from async handlers to error middleware — an
// unhandled rejection here would otherwise crash the whole service on the first DB error (see
// packages/twitch/src/http.ts, which this mirrors). Wrap every async route.
function asyncHandler(
  fn: (req: Request, res: Response) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

/** Any write that can change what loadEnabledEventActions returns must invalidate both this
 * process's cache and every other core replica's (see repo.ts / redis.ts). */
async function invalidateActions(deps: ExecutorDeps): Promise<void> {
  invalidateActionCache();
  await publishActionsChanged(deps.publisher);
}

// Reserved trigger id for the song-request cooldown — song requests aren't tied to a
// user-authored trigger, but reuse the same variables-backed cooldown mechanism.
const SONG_REQUEST_COOLDOWN_TRIGGER_ID = -1;
const SONG_REQUEST_COST = Number(process.env.SONG_REQUEST_COST ?? 0);
const SONG_REQUEST_COOLDOWN_MS = Number(process.env.SONG_REQUEST_COOLDOWN_MS ?? 0);

export function createHttpApp(deps: ExecutorDeps): Express {
  const app = express();
  app.use(requireServiceToken(resolveServiceToken(), { serviceName: 'core' }));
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

  // --- Actions / triggers / action steps ---

  app.get(
    '/actions',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(actions));
    }),
  );

  app.post(
    '/actions',
    asyncHandler(async (req, res) => {
      const [row] = await deps.db
        .insert(actions)
        .values({ name: req.body.name, enabled: req.body.enabled ?? true })
        .returning();
      await invalidateActions(deps);
      res.status(201).json(row);
    }),
  );

  app.post(
    '/actions/:id',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const [row] = await deps.db
        .update(actions)
        .set({ name: req.body.name, enabled: req.body.enabled, updatedAt: new Date() })
        .where(eq(actions.id, id))
        .returning();
      await invalidateActions(deps);
      res.json(row);
    }),
  );

  app.delete(
    '/actions/:id',
    asyncHandler(async (req, res) => {
      await deps.db.delete(actions).where(eq(actions.id, Number(req.params.id)));
      await invalidateActions(deps);
      res.status(204).end();
    }),
  );

  app.get(
    '/actions/:id',
    asyncHandler(async (req, res) => {
      const [row] = await deps.db
        .select()
        .from(actions)
        .where(eq(actions.id, Number(req.params.id)));
      if (!row) {
        res.status(404).json({ error: 'not found' });
        return;
      }
      res.json(row);
    }),
  );

  app.get(
    '/actions/:id/trigger',
    asyncHandler(async (req, res) => {
      const actionId = Number(req.params.id);
      const [trigger] = await deps.db
        .select()
        .from(triggers)
        .where(eq(triggers.actionId, actionId));
      if (!trigger) {
        res.json(null);
        return;
      }
      const [scheduled] = await deps.db
        .select()
        .from(scheduledTriggers)
        .where(eq(scheduledTriggers.actionId, actionId));
      res.json({ ...trigger, scheduled: scheduled ?? null });
    }),
  );

  app.get(
    '/actions/:id/steps',
    asyncHandler(async (req, res) => {
      res.json(await repo.loadActionSteps(deps.db, Number(req.params.id)));
    }),
  );

  app.put(
    '/actions/:id/steps',
    asyncHandler(async (req, res) => {
      const actionId = Number(req.params.id);
      await deps.db.delete(actionSteps).where(eq(actionSteps.actionId, actionId));
      const steps =
        (req.body.steps as Array<{ stepType: string; params: Record<string, unknown> }>) ?? [];
      if (steps.length > 0) {
        await deps.db.insert(actionSteps).values(
          steps.map((step, position) => ({
            actionId,
            position,
            stepType: step.stepType,
            params: step.params ?? {},
          })),
        );
      }
      await invalidateActions(deps);
      res.json(await repo.loadActionSteps(deps.db, actionId));
    }),
  );

  app.put(
    '/actions/:id/trigger',
    asyncHandler(async (req, res) => {
      const dangerous = findDangerousRegexPatterns(req.body.conditionTree);
      if (dangerous.length > 0) {
        res.status(400).json({
          error: `refusing to save a regex pattern that looks catastrophic to backtrack: ${dangerous[0]}`,
        });
        return;
      }

      const actionId = Number(req.params.id);
      const existing = await deps.db
        .select()
        .from(triggers)
        .where(eq(triggers.actionId, actionId))
        .limit(1);
      const values = {
        actionId,
        triggerType: req.body.triggerType ?? 'event',
        conditionTree: req.body.conditionTree,
        cooldownMs: req.body.cooldownMs ?? 0,
        cooldownScope: req.body.cooldownScope ?? 'global',
        channelPointCost: req.body.channelPointCost,
      };
      const row = existing[0]
        ? (
            await deps.db
              .update(triggers)
              .set(values)
              .where(eq(triggers.id, existing[0].id))
              .returning()
          )[0]
        : (await deps.db.insert(triggers).values(values).returning())[0];

      if (values.triggerType === 'timer') {
        await deps.db
          .insert(scheduledTriggers)
          .values({
            actionId,
            intervalMs: req.body.intervalMs,
            cronExpr: req.body.cronExpr,
            enabled: true,
          })
          .onConflictDoNothing();
      }
      await invalidateActions(deps);
      res.json(row);
    }),
  );

  // --- Test-fire: manually trigger an action, for the Dashboard's test button ---

  app.post(
    '/actions/:id/test-fire',
    asyncHandler(async (req, res) => {
      const syntheticEvent: StreamEvent = {
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        platform: 'internal',
        type: 'chat.command',
        source: { userId: 'test-fire', username: 'test-fire', displayName: 'Test Fire' },
        data: req.body.data ?? {},
      };
      await runActionById(Number(req.params.id), syntheticEvent, deps);
      res.json({ ok: true });
    }),
  );

  // --- Variables ---

  app.get(
    '/variables',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listVariables(deps.db));
    }),
  );

  app.delete(
    '/variables/:id',
    asyncHandler(async (req, res) => {
      await repo.deleteVariable(deps.db, Number(req.params.id));
      res.status(204).end();
    }),
  );

  app.get(
    '/variables/:scope/:key',
    asyncHandler(async (req, res) => {
      const scope = req.params.scope as 'global' | 'user';
      const value = await repo.getVariable(
        deps.db,
        scope,
        req.params.key,
        req.query.userId as string | undefined,
      );
      res.json({ value });
    }),
  );

  app.put(
    '/variables/:scope/:key',
    asyncHandler(async (req, res) => {
      const scope = req.params.scope as 'global' | 'user';
      await repo.setVariable(deps.db, scope, req.params.key, req.body.value, req.body.userId);
      res.json({ ok: true });
    }),
  );

  // --- Loyalty / leaderboard / redemption store ---

  app.get(
    '/loyalty/leaderboard',
    asyncHandler(async (req, res) => {
      res.json(await repo.getLeaderboard(deps.db, Number(req.query.limit ?? 10)));
    }),
  );

  app.get(
    '/loyalty/:platform/:userId',
    asyncHandler(async (req, res) => {
      const balance = await repo.getLoyaltyBalance(deps.db, req.params.platform, req.params.userId);
      res.json({ balance });
    }),
  );

  app.get(
    '/loyalty/:platform/:userId/history',
    asyncHandler(async (req, res) => {
      const history = await repo.getLoyaltyHistory(
        deps.db,
        req.params.platform,
        req.params.userId,
        Number(req.query.limit ?? 25),
      );
      res.json(history);
    }),
  );

  app.get(
    '/store',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listStoreItems(deps.db));
    }),
  );

  app.post(
    '/store/:itemId/redeem',
    asyncHandler(async (req, res) => {
      const { platform, userId, username } = req.body as {
        platform?: string;
        userId?: string;
        username?: string;
      };
      if (!platform || !userId || !username) {
        res.status(400).json({ ok: false, error: 'platform, userId, and username are required.' });
        return;
      }
      const result = await repo.redeemStoreItem(
        deps.db,
        Number(req.params.itemId),
        platform,
        userId,
        username,
      );
      res.status(result.ok ? 200 : 400).json(result);
    }),
  );

  // --- Song requests (alternate front door onto the same points system) ---

  app.get(
    '/songqueue',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listSongQueue(deps.db));
    }),
  );

  app.post(
    '/songqueue',
    asyncHandler(async (req, res) => {
      const { platform, userId, username, query } = req.body as {
        platform?: string;
        userId?: string;
        username?: string;
        query?: string;
      };
      if (!platform || !userId || !username || !query) {
        res
          .status(400)
          .json({ ok: false, error: 'platform, userId, username, and query are required.' });
        return;
      }
      const acquired = await tryAcquireCooldown(
        deps.publisher,
        SONG_REQUEST_COOLDOWN_TRIGGER_ID,
        'per-user',
        userId,
        SONG_REQUEST_COOLDOWN_MS,
      );
      if (!acquired) {
        res.status(429).json({ ok: false, error: 'Song request cooldown active.' });
        return;
      }
      const result = await repo.addSongRequest(
        deps.db,
        platform,
        userId,
        username,
        query,
        SONG_REQUEST_COST,
      );
      res.status(result.ok ? 201 : 400).json(result);
    }),
  );

  app.post(
    '/loyalty/:platform/:userId/adjust',
    asyncHandler(async (req, res) => {
      const delta = Number(req.body.delta);
      if (!Number.isFinite(delta) || delta === 0) {
        res.status(400).json({ error: 'delta must be a non-zero number' });
        return;
      }
      const balance = await repo.adjustLoyaltyBalance(
        deps.db,
        req.params.platform,
        req.params.userId,
        String(req.body.username ?? req.params.userId),
        delta,
      );
      res.json({ balance });
    }),
  );

  // --- Plugin registry (consumed by the Dashboard's Actions + Plugins pages) ---

  app.get('/action-steps', (_req, res) => {
    res.json(listActionStepManifests());
  });

  app.get(
    '/plugins',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(plugins));
    }),
  );

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this, an unhandled
  // rejection from any route above would terminate the process (see packages/twitch/src/http.ts).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[core] http request failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
