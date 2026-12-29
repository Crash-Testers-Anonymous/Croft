/** Dashboard API for the highlight overlay, Q&A, own badges, screen toys and the pixel canvas. */
import { asyncHandler, DEFAULT_THEME, parseToyParams } from '@streamtool/shared';
import type { Express, Response } from 'express';
import { z } from 'zod';
import {
  CHAT_OVERLAYS,
  hideHighlight,
  pushOverlay,
  putQuestionOnScreen,
  type ShowResult,
  showNextQuestion,
  showOnScreen,
} from '../chat-features.js';
import type { ExecutorDeps } from '../executor.js';
import { publishActionsChanged } from '../redis.js';
import * as repo from '../repo/chat-features.js';
import { invalidateActionCache } from '../repo.js';
import { validate } from '../validation.js';

const enabledSchema = z.object({ enabled: z.boolean() });
const showSchema = z.object({ id: z.number().int().positive() });
const badgeSchema = z.object({
  name: z.string().trim().min(1).max(40),
  symbol: z.enum(['star', 'crown', 'heart', 'trophy', 'flame', 'gem']).default('star'),
  colour: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default(DEFAULT_THEME.primary),
  // A file name in the overlays asset store, never a path or an outside address.
  image: z
    .string()
    .regex(/^[\w-]+\.(png|jpe?g|gif|webp)$/i)
    .nullable()
    .default(null),
});
const grantSchema = z.object({
  badge: z.string().trim().min(1),
  platform: z.enum(['twitch', 'youtube', 'tiktok', 'kick']),
  username: z.string().trim().min(1).max(100),
});

export function registerChatFeatureRoutes(app: Express, deps: ExecutorDeps): void {
  const { db, publisher } = deps;
  const badgesChanged = async () => {
    for (const overlay of CHAT_OVERLAYS) await pushOverlay(publisher, overlay, 'badges.update');
  };
  const sendShown = (res: Response, result: ShowResult) =>
    result.ok ? res.json(result) : res.status(422).json({ error: result.error });
  // Only a question that was on screen takes the screen with it.
  const hideIfShowing = async (questionId: number | null) => {
    const shown = await repo.getHighlight(db);
    if (shown?.kind === 'question' && (questionId === null || shown.questionId === questionId)) {
      await hideHighlight(db, publisher);
    }
  };

  app.get(
    '/chat-features/commands',
    asyncHandler(async (_req, res) => {
      res.json({ commands: await repo.featureCommandStates(db) });
    }),
  );

  app.post(
    '/chat-features/commands/:command',
    validate(enabledSchema),
    asyncHandler(async (req, res) => {
      const command = String(req.params.command);
      if (!repo.isFeatureCommand(command)) {
        res.status(404).json({ error: 'No such command.' });
        return;
      }
      await repo.setFeatureCommand(db, command, req.body.enabled);
      invalidateActionCache();
      await publishActionsChanged(publisher);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/chat/recent',
    asyncHandler(async (_req, res) => {
      res.json({ messages: await repo.listRecent(db, 50) });
    }),
  );

  app.get(
    '/highlight',
    asyncHandler(async (_req, res) => {
      res.json({ highlight: await repo.getHighlight(db) });
    }),
  );

  app.post(
    '/highlight',
    validate(showSchema),
    asyncHandler(async (req, res) => {
      const message = await repo.getRecent(db, req.body.id);
      if (!message) {
        res.status(404).json({ error: 'That message is gone.' });
        return;
      }
      sendShown(res, await showOnScreen(db, publisher, message));
    }),
  );

  app.delete(
    '/highlight',
    asyncHandler(async (_req, res) => {
      await hideHighlight(db, publisher);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/questions',
    asyncHandler(async (_req, res) => {
      res.json({ questions: await repo.listQuestions(db) });
    }),
  );

  app.post(
    '/questions/next',
    asyncHandler(async (_req, res) => {
      // An empty list is not an error: the screen is simply cleared.
      sendShown(res, (await showNextQuestion(db, publisher)) ?? { ok: true });
    }),
  );

  app.post(
    '/questions/:id/show',
    asyncHandler(async (req, res) => {
      const result = await putQuestionOnScreen(db, publisher, Number(req.params.id) || 0);
      if (!result) {
        res.status(404).json({ error: 'That question is gone.' });
        return;
      }
      sendShown(res, result);
    }),
  );

  app.delete(
    '/questions/:id',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id) || 0;
      const removed = await repo.removeQuestion(db, id);
      if (removed) await hideIfShowing(id);
      res.json({ removed });
    }),
  );

  app.delete(
    '/questions',
    asyncHandler(async (_req, res) => {
      const count = await repo.clearQuestions(db);
      await hideIfShowing(null);
      res.json({ count });
    }),
  );

  app.get(
    '/chat-badges',
    asyncHandler(async (_req, res) => {
      const [badges, grants] = await Promise.all([repo.listBadges(db), repo.listGrants(db)]);
      const names = new Map(badges.map((b) => [b.id, b.name]));
      res.json({
        badges,
        grants: grants.map((g) => ({
          badge: names.get(g.badgeId),
          platform: g.platform,
          username: g.username,
        })),
      });
    }),
  );

  app.post(
    '/chat-badges',
    validate(badgeSchema),
    asyncHandler(async (req, res) => {
      const badge = await repo.createBadge(db, req.body);
      if (!badge) {
        res.status(409).json({ error: 'A badge with that name already exists.' });
        return;
      }
      await badgesChanged();
      res.json({ badge });
    }),
  );

  app.post(
    '/chat-badges/grants',
    validate(grantSchema),
    asyncHandler(async (req, res) => {
      const { badge, platform, username } = req.body;
      if (!(await repo.grantBadge(db, badge, platform, username))) {
        res.status(404).json({ error: 'No such badge.' });
        return;
      }
      await badgesChanged();
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/chat-badges/grants',
    validate(grantSchema),
    asyncHandler(async (req, res) => {
      const { badge, platform, username } = req.body;
      await repo.revokeBadge(db, badge, platform, username);
      await badgesChanged();
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/chat-badges/:id',
    asyncHandler(async (req, res) => {
      const removed = await repo.deleteBadge(db, Number(req.params.id) || 0);
      if (removed) await badgesChanged();
      res.json({ removed });
    }),
  );

  app.post(
    '/toys/play',
    asyncHandler(async (req, res) => {
      const toy = parseToyParams(req.body ?? {});
      if (!toy) {
        res.status(400).json({ error: 'unknown toy' });
        return;
      }
      // Test button: the overlay only. Rewards run the `toy.play` step, which also drives OBS.
      await pushOverlay(publisher, 'screen-toys', 'toy.play', {
        toy: toy.toy,
        count: toy.count,
        seconds: toy.seconds,
        title: toy.title,
        name: 'Test',
      });
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/pixels',
    asyncHandler(async (_req, res) => {
      await repo.clearPixels(db);
      await pushOverlay(publisher, 'pixel-canvas', 'pixel.clear');
      res.json({ ok: true });
    }),
  );
}
