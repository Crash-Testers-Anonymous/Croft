/**
 * Channel point reward management REST (consumed by core/Dashboard, per
 * Phase 3 spec) plus /health. Twitch's Custom Rewards API is the source of
 * truth; twitch_channel_point_rewards is a local cache so the Dashboard
 * doesn't round-trip Helix on every page load.
 */
import { type Database, pingDb, schema } from '@streamtool/db';
import {
  createReadinessHandler,
  requireServiceToken,
  resolveServiceToken,
} from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';
import { eq } from 'drizzle-orm';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import * as api from './api.js';

export interface HttpDeps {
  db: Database;
  broadcasterId: string;
  api: ApiClient | null;
}

// Express 4 doesn't forward rejected promises from async handlers to error
// middleware — an unhandled rejection here would otherwise crash the whole
// service on the first Twitch API 4xx or DB error. Wrap every async route.
function asyncHandler(
  fn: (req: Request, res: Response) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

export function createHttpApp(deps: HttpDeps): Express {
  const app = express();
  app.use(requireServiceToken(resolveServiceToken(), { serviceName: 'twitch' }));
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'twitch', status: 'ok' }));

  // Dependency-aware: fails (503) if Postgres is unreachable. Redis/EventSub connectivity is
  // intentionally not checked here — a streamer who hasn't connected an account yet, or a Redis
  // blip, leaves this service running with its HTTP API (rewards CRUD, etc) still fully
  // functional against Postgres, same as the "HTTP API still serving" behavior in index.ts.
  app.get('/ready', createReadinessHandler([{ name: 'postgres', check: () => pingDb() }]));

  app.get(
    '/rewards',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(schema.twitchChannelPointRewards));
    }),
  );

  app.post(
    '/rewards',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      const reward = await api.createReward(deps.api, deps.broadcasterId, {
        title: req.body.title,
        cost: req.body.cost,
        prompt: req.body.prompt,
        isUserInputRequired: req.body.isUserInputRequired,
        backgroundColor: req.body.backgroundColor,
      });
      const [row] = await deps.db
        .insert(schema.twitchChannelPointRewards)
        .values({
          rewardId: reward.id,
          title: reward.title,
          cost: reward.cost,
          prompt: reward.prompt,
          enabled: reward.isEnabled,
          backgroundColor: reward.backgroundColor,
          isUserInputRequired: reward.userInputRequired,
          linkedActionId: req.body.linkedActionId ?? null,
        })
        .returning();
      res.status(201).json(row);
    }),
  );

  app.put(
    '/rewards/:id',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      const id = Number(req.params.id);
      const [existing] = await deps.db
        .select()
        .from(schema.twitchChannelPointRewards)
        .where(eq(schema.twitchChannelPointRewards.id, id))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'not found' });

      const reward = await api.updateReward(deps.api, deps.broadcasterId, existing.rewardId, {
        title: req.body.title,
        cost: req.body.cost,
        prompt: req.body.prompt,
        isEnabled: req.body.enabled,
        backgroundColor: req.body.backgroundColor,
      });
      const [row] = await deps.db
        .update(schema.twitchChannelPointRewards)
        .set({
          title: reward.title,
          cost: reward.cost,
          prompt: reward.prompt,
          enabled: reward.isEnabled,
          backgroundColor: reward.backgroundColor,
          linkedActionId: req.body.linkedActionId ?? existing.linkedActionId,
          updatedAt: new Date(),
        })
        .where(eq(schema.twitchChannelPointRewards.id, id))
        .returning();
      res.json(row);
    }),
  );

  app.delete(
    '/rewards/:id',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      const id = Number(req.params.id);
      const [existing] = await deps.db
        .select()
        .from(schema.twitchChannelPointRewards)
        .where(eq(schema.twitchChannelPointRewards.id, id))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'not found' });

      await api.deleteReward(deps.api, deps.broadcasterId, existing.rewardId);
      await deps.db
        .delete(schema.twitchChannelPointRewards)
        .where(eq(schema.twitchChannelPointRewards.id, id));
      res.status(204).end();
    }),
  );

  app.post(
    '/rewards/:id/redemptions/:redemptionId',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      const id = Number(req.params.id);
      const [existing] = await deps.db
        .select()
        .from(schema.twitchChannelPointRewards)
        .where(eq(schema.twitchChannelPointRewards.id, id))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'not found' });

      const status = req.body.status === 'fulfilled' ? 'FULFILLED' : 'CANCELED';
      await api.updateRedemptionStatus(
        deps.api,
        deps.broadcasterId,
        existing.rewardId,
        req.params.redemptionId,
        status,
      );
      res.json({ ok: true });
    }),
  );

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this,
  // an unhandled rejection from any route above would terminate the process.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[twitch] http request failed:', err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
