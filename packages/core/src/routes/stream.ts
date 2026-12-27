/**
 * Stream info (title, YouTube broadcasts). Split out of http.ts (R7 in
 * docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import { pushStreamTitle, refreshYoutube } from '../stream-title.js';
import { updateStreamTitleSchema, validate } from '../validation.js';

export function registerStreamRoutes(app: Express, deps: ExecutorDeps): void {
  // Sets the title on every connected platform (see stream-title.ts). Title-only: category/game is
  // a platform-specific ID with no shared lookup yet.
  app.post(
    '/stream/title',
    validate(updateStreamTitleSchema),
    asyncHandler(async (req, res) => {
      const push = await pushStreamTitle(deps, req.body);
      if (!push) {
        res
          .status(400)
          .json({ error: 'No connected Twitch, YouTube or Kick streamer account to update.' });
        return;
      }
      res.json({ ok: true, ...push });
    }),
  );

  app.post(
    '/stream/youtube/refresh',
    asyncHandler(async (_req, res) => {
      if (!(await refreshYoutube(deps))) {
        res.status(400).json({ error: 'No connected YouTube streamer account.' });
        return;
      }
      res.json({ ok: true });
    }),
  );
}
