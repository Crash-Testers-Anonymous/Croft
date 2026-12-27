/**
 * Actions / triggers / action-steps CRUD + test-fire + the derived /commands list. Split out of
 * what used to be one 768-line http.ts (R7 in docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended
 * Refactors — "49 routes in one file is the main cohesion problem in core"). Pure relocation: every
 * handler body below is unchanged from http.ts, just grouped by domain — see that file's own git
 * history if you need the pre-split version for comparison.
 */
import { randomUUID } from 'node:crypto';
import { actionSteps, actions, scheduledTriggers, triggers } from '@streamtool/db';
import { asyncHandler, type StreamEvent } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { listCommands, publicCommands } from '../commands.js';
import { findDangerousRegexPatterns } from '../conditions.js';
import { type ExecutorDeps, runActionById } from '../executor.js';
import { publishActionsChanged } from '../redis.js';
import * as repo from '../repo.js';
import { invalidateActionCache } from '../repo.js';
import {
  createActionSchema,
  testFireSchema,
  updateActionSchema,
  updateActionStepsSchema,
  updateActionTriggerSchema,
  validate,
} from '../validation.js';

/** Any write that can change what loadEnabledEventActions returns must invalidate both this
 * process's cache and every other core replica's (see repo.ts / redis.ts). */
async function invalidateActions(deps: ExecutorDeps): Promise<void> {
  invalidateActionCache();
  await publishActionsChanged(deps.publisher);
}

export function registerActionRoutes(app: Express, deps: ExecutorDeps): void {
  // --- Actions / triggers / action steps ---

  app.get(
    '/actions',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(actions));
    }),
  );

  app.post(
    '/actions',
    validate(createActionSchema),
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
    validate(updateActionSchema),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const [row] = await deps.db
        .update(actions)
        .set({
          name: req.body.name,
          enabled: req.body.enabled,
          description: req.body.description,
          updatedAt: new Date(),
        })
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
    validate(updateActionStepsSchema),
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
    validate(updateActionTriggerSchema),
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
        const scheduled = {
          intervalMs: req.body.intervalMs,
          cronExpr: req.body.cronExpr,
          enabled: true,
        };
        await deps.db
          .insert(scheduledTriggers)
          .values({ actionId, ...scheduled })
          .onConflictDoUpdate({ target: scheduledTriggers.actionId, set: scheduled });
      } else {
        await deps.db.delete(scheduledTriggers).where(eq(scheduledTriggers.actionId, actionId));
      }
      await invalidateActions(deps);
      res.json(row);
    }),
  );

  // --- Chat commands (derived from actions/triggers, see commands.ts) ---

  app.get(
    '/commands',
    asyncHandler(async (_req, res) => {
      res.json(await listCommands(deps.db));
    }),
  );

  // public-api's list: only what a viewer can use, without internals.
  app.get(
    '/commands/public',
    asyncHandler(async (_req, res) => {
      res.json(await publicCommands(deps.db));
    }),
  );

  // --- Test-fire: manually trigger an action, for the Dashboard's test button ---

  app.post(
    '/actions/:id/test-fire',
    validate(testFireSchema),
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
}
