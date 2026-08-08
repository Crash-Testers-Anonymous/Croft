/**
 * Variables (global/user-scoped key-value store). Split out of http.ts (R7 in
 * docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import * as repo from '../repo.js';
import { setVariableSchema, validate } from '../validation.js';

export function registerVariableRoutes(app: Express, deps: ExecutorDeps): void {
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
    validate(setVariableSchema),
    asyncHandler(async (req, res) => {
      const scope = req.params.scope as 'global' | 'user';
      await repo.setVariable(deps.db, scope, req.params.key, req.body.value, req.body.userId);
      res.json({ ok: true });
    }),
  );
}
