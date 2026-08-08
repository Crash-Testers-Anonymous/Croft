/**
 * Stream info (title update). Split out of http.ts (R7 in
 * docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale.
 */
import { platformAccounts } from '@streamtool/db';
import { asyncHandler } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import { publishCommand } from '../redis.js';
import { updateStreamTitleSchema, validate } from '../validation.js';

export function registerStreamRoutes(app: Express, deps: ExecutorDeps): void {
  // Backs the dashboard Overview page's "Quick settings" panel — fires stream.update_info (see
  // plugins/dispatch.ts) to every connected Twitch/YouTube streamer account, the same dispatch
  // step an action's stream.update_info step already uses, just reachable directly instead of
  // only through an action. Title-only for now: title is a plain string on every platform, but
  // category/game is a platform-specific ID (Twitch category ID vs YouTube category ID) with no
  // shared lookup UI yet — out of scope here, see the backlog doc.
  app.post(
    '/stream/title',
    validate(updateStreamTitleSchema),
    asyncHandler(async (req, res) => {
      const title = req.body.title;
      const streamerAccounts = await deps.db
        .select()
        .from(platformAccounts)
        .where(and(eq(platformAccounts.role, 'streamer'), eq(platformAccounts.enabled, true)));
      const targets = streamerAccounts.filter(
        (a) => a.connectedAt && (a.platform === 'twitch' || a.platform === 'youtube'),
      );
      if (targets.length === 0) {
        res
          .status(400)
          .json({ error: 'No connected Twitch or YouTube streamer account to update.' });
        return;
      }
      await Promise.all(
        targets.map((account) =>
          publishCommand(deps.publisher, {
            target: account.platform,
            type: 'stream.update_info',
            payload: { title },
          }),
        ),
      );
      res.json({ ok: true, updated: targets.map((a) => a.platform) });
    }),
  );
}
