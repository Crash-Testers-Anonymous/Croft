/**
 * Small standalone GETs that don't belong to any larger domain module — event-types, the plugin
 * registry, and installed plugin rows. Split out of http.ts (R7 in
 * the engineering review of 2026-08-07's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale.
 */
import { loadTheme, plugins } from '@streamtool/db';
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import { LOGGED_EVENT_TYPES } from '../event-log.js';
import type { ExecutorDeps } from '../executor.js';
import { listActionStepManifests } from '../plugins/registry.js';

export function registerMiscRoutes(app: Express, deps: ExecutorDeps): void {
  app.get(
    '/theme',
    asyncHandler(async (_req, res) => {
      res.json(await loadTheme(deps.db));
    }),
  );

  // --- Event log ---

  // The full set of event types that ever get written to the `events` table — see
  // LOGGED_EVENT_TYPES's own comment for why this is an include-list. Lets a consumer (the
  // dashboard's home feed filter) offer every possible type as a checkbox, including ones like a
  // freshly-connected platform's `follow` that haven't actually appeared in the table yet.
  app.get('/event-types', (_req, res) => {
    res.json({ types: [...LOGGED_EVENT_TYPES].sort() });
  });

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
}
