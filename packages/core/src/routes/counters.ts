/**
 * Counters (deaths, wins, or anything else a streamer wants to track). Split out of http.ts (R7
 * in docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import { publishCommand } from '../redis.js';
import * as repo from '../repo.js';
import { adjustCounterSchema, createCounterSchema, validate } from '../validation.js';

export function registerCounterRoutes(app: Express, deps: ExecutorDeps): void {
  app.get(
    '/counters',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listCountersWithValues(deps.db));
    }),
  );

  app.post(
    '/counters',
    validate(createCounterSchema),
    asyncHandler(async (req, res) => {
      const { name, resetOnGameChange } = req.body;
      const row = await repo.createCounter(deps.db, name, Boolean(resetOnGameChange));
      res.status(201).json(row);
    }),
  );

  app.delete(
    '/counters/:id',
    asyncHandler(async (req, res) => {
      await repo.deleteCounter(deps.db, Number(req.params.id));
      res.status(204).end();
    }),
  );

  app.post(
    '/counters/:id/adjust',
    validate(adjustCounterSchema),
    asyncHandler(async (req, res) => {
      const delta = req.body.delta;
      const result = await repo.adjustCounter(deps.db, Number(req.params.id), delta);
      if (!result) {
        res.status(404).json({ error: 'Counter not found.' });
        return;
      }
      await publishCommand(deps.publisher, {
        target: 'overlays',
        type: 'overlay.trigger',
        payload: {
          overlay: 'counter',
          type: 'counter.update',
          data: { counterId: Number(req.params.id), ...result },
        },
      });
      res.json(result);
    }),
  );

  app.post(
    '/counters/:id/reset',
    asyncHandler(async (req, res) => {
      const result = await repo.resetCounter(deps.db, Number(req.params.id));
      if (!result) {
        res.status(404).json({ error: 'Counter not found.' });
        return;
      }
      await publishCommand(deps.publisher, {
        target: 'overlays',
        type: 'overlay.trigger',
        payload: {
          overlay: 'counter',
          type: 'counter.update',
          data: { counterId: Number(req.params.id), ...result },
        },
      });
      res.json(result);
    }),
  );
}
