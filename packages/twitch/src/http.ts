/**
 * Channel point reward management REST (consumed by core/Dashboard, per
 * Phase 3 spec) plus /health. Twitch's Custom Rewards API is the source of
 * truth; twitch_channel_point_rewards is a local cache so the Dashboard
 * doesn't round-trip Helix on every page load.
 */
import { type Database, schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import express, { type Express } from 'express';
import * as api from './api.js';
import type { TwitchApiClient } from './auth.js';

export interface HttpDeps {
  db: Database;
  broadcasterId: string;
  streamerApi: TwitchApiClient | null;
}

export function createHttpApp(deps: HttpDeps): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'twitch', status: 'ok' }));

  app.get('/rewards', async (_req, res) => {
    res.json(await deps.db.select().from(schema.twitchChannelPointRewards));
  });

  app.post('/rewards', async (req, res) => {
    if (!deps.streamerApi) return res.status(409).json({ error: 'streamer account not connected' });
    const reward = await api.createReward(deps.streamerApi, deps.broadcasterId, {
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
        enabled: reward.is_enabled,
        backgroundColor: reward.background_color,
        isUserInputRequired: reward.is_user_input_required,
        linkedActionId: req.body.linkedActionId ?? null,
      })
      .returning();
    res.status(201).json(row);
  });

  app.put('/rewards/:id', async (req, res) => {
    if (!deps.streamerApi) return res.status(409).json({ error: 'streamer account not connected' });
    const id = Number(req.params.id);
    const [existing] = await deps.db
      .select()
      .from(schema.twitchChannelPointRewards)
      .where(eq(schema.twitchChannelPointRewards.id, id))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'not found' });

    const reward = await api.updateReward(deps.streamerApi, deps.broadcasterId, existing.rewardId, {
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
        enabled: reward.is_enabled,
        backgroundColor: reward.background_color,
        linkedActionId: req.body.linkedActionId ?? existing.linkedActionId,
        updatedAt: new Date(),
      })
      .where(eq(schema.twitchChannelPointRewards.id, id))
      .returning();
    res.json(row);
  });

  app.delete('/rewards/:id', async (req, res) => {
    if (!deps.streamerApi) return res.status(409).json({ error: 'streamer account not connected' });
    const id = Number(req.params.id);
    const [existing] = await deps.db
      .select()
      .from(schema.twitchChannelPointRewards)
      .where(eq(schema.twitchChannelPointRewards.id, id))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'not found' });

    await api.deleteReward(deps.streamerApi, deps.broadcasterId, existing.rewardId);
    await deps.db
      .delete(schema.twitchChannelPointRewards)
      .where(eq(schema.twitchChannelPointRewards.id, id));
    res.status(204).end();
  });

  app.post('/rewards/:id/redemptions/:redemptionId', async (req, res) => {
    if (!deps.streamerApi) return res.status(409).json({ error: 'streamer account not connected' });
    const id = Number(req.params.id);
    const [existing] = await deps.db
      .select()
      .from(schema.twitchChannelPointRewards)
      .where(eq(schema.twitchChannelPointRewards.id, id))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'not found' });

    const status = req.body.status === 'fulfilled' ? 'FULFILLED' : 'CANCELED';
    await api.updateRedemptionStatus(
      deps.streamerApi,
      deps.broadcasterId,
      existing.rewardId,
      req.params.redemptionId,
      status,
    );
    res.json({ ok: true });
  });

  return app;
}
