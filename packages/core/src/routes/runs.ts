/** Run history, per-action queues, and timer gates. */
import { randomUUID } from 'node:crypto';
import { actions } from '@streamtool/db';
import { asyncHandler, type StreamEvent } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { z } from 'zod';
import { flattenSteps, POINT_MOVING_STEPS, type StepLike } from '../engine/flow.js';
import { missingForRerun } from '../engine/history-event.js';
import { MAX_KEEP_DAYS } from '../engine/runs.js';
import { type ExecutorDeps, startAction } from '../executor.js';
import { publishActionsChanged } from '../redis.js';
import { setTimerRule } from '../repo/timer-rules.js';
import * as repo from '../repo.js';
import { validate } from '../validation.js';

const settingsSchema = z.object({ keepDays: z.number().int().min(0).max(MAX_KEEP_DAYS) });
const queueSchema = z.object({ queue: z.string().trim().max(64).nullable() });
const timerRuleSchema = z.object({
  onlyWhenLive: z.boolean(),
  minChatLines: z.number().int().min(0).max(10_000),
});

/** The first step, here or in any action it calls, that would move a viewer's points again. */
export async function pointMovingStep(
  loadSteps: (actionId: number) => Promise<StepLike[]>,
  actionId: number,
  seen = new Set<number>(),
): Promise<string | null> {
  if (seen.has(actionId)) return null;
  seen.add(actionId);
  for (const step of flattenSteps(await loadSteps(actionId))) {
    if (POINT_MOVING_STEPS.has(step.stepType)) return step.stepType;
    if (step.stepType === 'action.run') {
      const found = await pointMovingStep(loadSteps, Number(step.params?.actionId), seen);
      if (found) return found;
    }
  }
  return null;
}

export function registerRunRoutes(app: Express, deps: ExecutorDeps): void {
  const runs = () => {
    if (!deps.runs) throw new Error('run history is not started');
    return deps.runs;
  };

  app.get(
    '/action-runs',
    asyncHandler(async (req, res) => {
      res.json(
        await runs().list({
          actionId: Number(req.query.actionId) || undefined,
          status: req.query.status ? String(req.query.status) : undefined,
          limit: Number(req.query.limit) || undefined,
        }),
      );
    }),
  );

  app.delete(
    '/action-runs/queued',
    asyncHandler(async (req, res) => {
      const queue = req.query.queue ? String(req.query.queue) : undefined;
      res.json({ cleared: await runs().clearQueued(queue) });
    }),
  );

  app.post(
    '/action-runs/:id/rerun',
    asyncHandler(async (req, res) => {
      const run = await runs().get(Number(req.params.id) || 0);
      const [action] = run?.actionId
        ? await deps.db.select().from(actions).where(eq(actions.id, run.actionId))
        : [];
      if (!run || !action) {
        res.status(404).json({ error: 'that run or its action no longer exists' });
        return;
      }
      const moves = await pointMovingStep((id) => repo.loadActionSteps(deps.db, id), action.id);
      if (moves) {
        res.status(409).json({
          error: `not run again: "${moves}" would move a viewer's points a second time`,
        });
        return;
      }
      const missing = missingForRerun(run.event);
      if (missing) {
        res.status(409).json({ error: `not run again: ${missing}` });
        return;
      }
      const event = {
        ...(run.event as unknown as StreamEvent),
        id: randomUUID(),
        timestamp: new Date().toISOString(),
      };
      const steps = await repo.loadActionSteps(deps.db, action.id);
      // Not awaited: an action with a delay step must not hold the request open.
      void startAction({ id: action.id, name: action.name, steps }, event, deps, 0, {
        origin: 'rerun',
      }).catch(() => undefined);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/action-history/settings',
    asyncHandler(async (_req, res) => {
      res.json({ keepDays: await runs().keepDays() });
    }),
  );

  app.put(
    '/action-history/settings',
    validate(settingsSchema),
    asyncHandler(async (req, res) => {
      await runs().setKeepDays(req.body.keepDays);
      res.json({ keepDays: req.body.keepDays });
    }),
  );

  app.get(
    '/actions/:id/queue',
    asyncHandler(async (req, res) => {
      res.json({ queue: await runs().queueFor(Number(req.params.id)) });
    }),
  );

  app.put(
    '/actions/:id/queue',
    validate(queueSchema),
    asyncHandler(async (req, res) => {
      await runs().setQueue(Number(req.params.id), req.body.queue || null);
      await publishActionsChanged(deps.publisher);
      res.json({ queue: req.body.queue || null });
    }),
  );

  app.put(
    '/actions/:id/timer-rule',
    validate(timerRuleSchema),
    asyncHandler(async (req, res) => {
      const found = await setTimerRule(deps.db, Number(req.params.id), req.body);
      if (!found) {
        res.status(404).json({ error: 'no such action' });
        return;
      }
      res.json(req.body);
    }),
  );
}
