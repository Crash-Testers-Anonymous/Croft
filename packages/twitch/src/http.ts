/**
 * Channel point reward management REST (consumed by core/Dashboard, per
 * Phase 3 spec) plus /health. Twitch's Custom Rewards API is the source of
 * truth; twitch_channel_point_rewards is a local cache so the Dashboard
 * doesn't round-trip Helix on every page load.
 */
import { type Database, pingDb, schema } from '@streamtool/db';
import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  JSON_API_CSP,
  requireServiceToken,
  resolveServiceToken,
  securityHeaders,
} from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';
import { eq } from 'drizzle-orm';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import * as api from './api.js';
import { createToolsRouter, twitchErrorMessage } from './tools-routes.js';

const log = createLogger('twitch');

export interface HttpDeps {
  db: Database;
  broadcasterId: string;
  api: ApiClient | null;
  /** The account moderator calls run as (the bot when connected). */
  moderatorId?: string;
}

export function createHttpApp(deps: HttpDeps): Express {
  const app = express();
  app.use(securityHeaders({ contentSecurityPolicy: JSON_API_CSP }));
  app.use(requireServiceToken(resolveServiceToken(), { serviceName: 'twitch' }));
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'twitch', status: 'ok' }));

  // Dependency-aware: fails (503) if Postgres is unreachable. Redis/EventSub connectivity is
  // intentionally not checked here — a streamer who hasn't connected an account yet, or a Redis
  // blip, leaves this service running with its HTTP API (rewards CRUD, etc) still fully
  // functional against Postgres, same as the "HTTP API still serving" behavior in index.ts.
  app.get('/ready', createReadinessHandler([{ name: 'postgres', check: () => pingDb() }]));

  // Consumed by the overlays service (see packages/overlays/src/clips.ts) to merge Twitch's own
  // clips into the BRB clips-overlay pool alongside locally-uploaded files. No orientation filter
  // here — Twitch clips are always cut from the broadcaster's own landscape stream, so there's
  // nothing to filter; the overlay-side orientation filter only ever applies to the uploaded half.
  app.get(
    '/clips',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      const limitRaw = Number(req.query.limit);
      const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 20;
      const clips = await api.getTopClips(deps.api, deps.broadcasterId, limit);
      res.json(clips);
    }),
  );

  // Profile picture for the drop game's parachute (overlays' avatar-lookup.ts).
  app.get(
    '/users/:id/avatar',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      if (!/^\d{1,20}$/.test(req.params.id)) return res.status(400).json({ error: 'bad id' });
      const user = await deps.api.users.getUserById(req.params.id);
      if (!user) return res.status(404).json({ error: 'not found' });
      res.json({ url: user.profilePictureUrl });
    }),
  );

  // The overlays service's shoutout card (see packages/overlays/src/shoutout.ts).
  app.get(
    '/shoutout/:login',
    asyncHandler(async (req, res) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      const { login } = req.params;
      if (!/^[A-Za-z0-9_]{1,25}$/.test(login)) {
        return res.status(400).json({ error: 'invalid channel name' });
      }
      const info = await api.getShoutoutInfo(deps.api, login);
      if (!info) return res.status(404).json({ error: 'no such channel' });
      res.json(info);
    }),
  );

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
        enabled: req.body.enabled,
        cooldownSeconds: req.body.cooldownSeconds,
        autoFulfill: req.body.autoFulfill,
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

  app.use('/tools', createToolsRouter(deps));

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this,
  // an unhandled rejection from any route above would terminate the process.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error('http request failed', { error: err });
    const status = Number((err as { statusCode?: unknown } | null)?.statusCode);
    if (!res.headersSent && status >= 400 && status < 500) {
      // Twitch said no, for example to a second reward with the same title: pass on its reason.
      res.status(502).json({ error: twitchErrorMessage(err) });
    } else if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
