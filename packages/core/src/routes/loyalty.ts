/**
 * Loyalty balance/leaderboard/history/adjust + the redemption store. Split out of http.ts (R7 in
 * docs/ENGINEERING-REVIEW-2026-08-07.md's Recommended Refactors). Pure relocation, no logic
 * changes — see routes/actions.ts's own doc comment for the full split rationale. /store lives
 * here rather than its own file since it's the same loyalty-economy domain (redeeming points),
 * not a separate concern — matches how repo/loyalty.ts itself already groups both.
 */
import { asyncHandler } from '@streamtool/shared';
import type { Express } from 'express';
import type { ExecutorDeps } from '../executor.js';
import * as repo from '../repo.js';
import { adjustLoyaltySchema, redeemStoreItemSchema, validate } from '../validation.js';

export function registerLoyaltyRoutes(app: Express, deps: ExecutorDeps): void {
  // --- Loyalty / leaderboard / redemption store ---

  app.get(
    '/loyalty/leaderboard',
    asyncHandler(async (req, res) => {
      res.json(await repo.getLeaderboard(deps.db, Number(req.query.limit ?? 10)));
    }),
  );

  app.get(
    '/loyalty/:platform/:userId',
    asyncHandler(async (req, res) => {
      const balance = await repo.getLoyaltyBalance(deps.db, req.params.platform, req.params.userId);
      res.json({ balance });
    }),
  );

  app.get(
    '/loyalty/:platform/:userId/history',
    asyncHandler(async (req, res) => {
      const history = await repo.getLoyaltyHistory(
        deps.db,
        req.params.platform,
        req.params.userId,
        Number(req.query.limit ?? 25),
      );
      res.json(history);
    }),
  );

  app.get(
    '/store',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listStoreItems(deps.db));
    }),
  );

  app.post(
    '/store/:itemId/redeem',
    validate(redeemStoreItemSchema),
    asyncHandler(async (req, res) => {
      const { platform, userId, username } = req.body;
      const result = await repo.redeemStoreItem(
        deps.db,
        Number(req.params.itemId),
        platform,
        userId,
        username,
      );
      res.status(result.ok ? 200 : 400).json(result);
    }),
  );

  app.post(
    '/loyalty/:platform/:userId/adjust',
    validate(adjustLoyaltySchema),
    asyncHandler(async (req, res) => {
      const delta = req.body.delta;
      const balance = await repo.adjustLoyaltyBalance(
        deps.db,
        req.params.platform,
        req.params.userId,
        String(req.body.username ?? req.params.userId),
        delta,
      );
      res.json({ balance });
    }),
  );
}
