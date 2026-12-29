/**
 * Game queue dashboard API (Tier 3 D4) — "who's up next," not to be confused with the song
 * request queue (routes/songqueue.ts). Split out of http.ts (R7 in
 * the engineering review of 2026-08-07's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import { pushQueueToOverlay } from '../plugins/builtin/queue.js';
import * as repo from '../repo.js';
import { queueConfigSchema, queueRemoveSchema, validate } from '../validation.js';

export function registerQueueRoutes(app: Express, deps: ExecutorDeps): void {
  app.get(
    '/queue',
    asyncHandler(async (_req, res) => {
      const [entries, config] = await Promise.all([
        repo.listQueue(deps.db),
        repo.getQueueConfig(deps.db),
      ]);
      res.json({ entries, config });
    }),
  );

  app.post(
    '/queue/next',
    asyncHandler(async (_req, res) => {
      const next = await repo.popNextInQueue(deps.db);
      await pushQueueToOverlay(deps);
      res.json({ entry: next });
    }),
  );

  app.post(
    '/queue/remove',
    validate(queueRemoveSchema),
    asyncHandler(async (req, res) => {
      const removed = await repo.removeFromQueue(deps.db, req.body.username);
      await pushQueueToOverlay(deps);
      res.json({ removed });
    }),
  );

  app.post(
    '/queue/clear',
    asyncHandler(async (_req, res) => {
      const count = await repo.clearQueue(deps.db);
      await pushQueueToOverlay(deps);
      res.json({ count });
    }),
  );

  app.post(
    '/queue/config',
    validate(queueConfigSchema),
    asyncHandler(async (req, res) => {
      const config = await repo.updateQueueConfig(deps.db, { maxSize: req.body.maxSize });
      res.json(config);
    }),
  );
}
