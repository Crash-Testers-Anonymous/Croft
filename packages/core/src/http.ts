import { randomUUID } from 'node:crypto';
import { actionSteps, actions, plugins, scheduledTriggers, triggers } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import express, { type Express } from 'express';
import { type ExecutorDeps, runActionById } from './executor.js';
import { listActionStepManifests } from './plugins/registry.js';
import * as repo from './repo.js';

export function createHttpApp(deps: ExecutorDeps): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'core', status: 'ok' }));

  // --- Actions / triggers / action steps ---

  app.get('/actions', async (_req, res) => {
    res.json(await deps.db.select().from(actions));
  });

  app.post('/actions', async (req, res) => {
    const [row] = await deps.db
      .insert(actions)
      .values({ name: req.body.name, enabled: req.body.enabled ?? true })
      .returning();
    res.status(201).json(row);
  });

  app.post('/actions/:id', async (req, res) => {
    const id = Number(req.params.id);
    const [row] = await deps.db
      .update(actions)
      .set({ name: req.body.name, enabled: req.body.enabled, updatedAt: new Date() })
      .where(eq(actions.id, id))
      .returning();
    res.json(row);
  });

  app.delete('/actions/:id', async (req, res) => {
    await deps.db.delete(actions).where(eq(actions.id, Number(req.params.id)));
    res.status(204).end();
  });

  app.get('/actions/:id/steps', async (req, res) => {
    res.json(await repo.loadActionSteps(deps.db, Number(req.params.id)));
  });

  app.put('/actions/:id/steps', async (req, res) => {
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
    res.json(await repo.loadActionSteps(deps.db, actionId));
  });

  app.put('/actions/:id/trigger', async (req, res) => {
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
    res.json(row);
  });

  // --- Test-fire: manually trigger an action, for the Dashboard's test button ---

  app.post('/actions/:id/test-fire', async (req, res) => {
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
  });

  // --- Variables ---

  app.get('/variables/:scope/:key', async (req, res) => {
    const scope = req.params.scope as 'global' | 'user';
    const value = await repo.getVariable(
      deps.db,
      scope,
      req.params.key,
      req.query.userId as string | undefined,
    );
    res.json({ value });
  });

  app.put('/variables/:scope/:key', async (req, res) => {
    const scope = req.params.scope as 'global' | 'user';
    await repo.setVariable(deps.db, scope, req.params.key, req.body.value, req.body.userId);
    res.json({ ok: true });
  });

  // --- Loyalty / leaderboard / redemption store ---

  app.get('/loyalty/leaderboard', async (req, res) => {
    res.json(await repo.getLeaderboard(deps.db, Number(req.query.limit ?? 10)));
  });

  app.get('/loyalty/:platform/:userId', async (req, res) => {
    const balance = await repo.getLoyaltyBalance(deps.db, req.params.platform, req.params.userId);
    res.json({ balance });
  });

  // --- Plugin registry (consumed by the Dashboard's Actions + Plugins pages) ---

  app.get('/action-steps', (_req, res) => {
    res.json(listActionStepManifests());
  });

  app.get('/plugins', async (_req, res) => {
    res.json(await deps.db.select().from(plugins));
  });

  return app;
}
