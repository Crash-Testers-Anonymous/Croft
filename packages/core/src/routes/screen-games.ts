/** Dashboard API of the screen games: settings, what is on now, and blocked viewers. */
import { asyncHandler, SCREEN_GAMES, type ScreenGame } from '@streamtool/shared';
import type { Express } from 'express';
import { z } from 'zod';
import type { ExecutorDeps } from '../executor.js';
import { spawnRandom } from '../games/catch-game.js';
import { dayIn } from '../games/drop-physics.js';
import * as repo from '../repo.js';
import { validate } from '../validation.js';

const blockSchema = z.object({
  platform: z.enum(['twitch', 'youtube', 'tiktok', 'kick']),
  viewer: z.string().trim().min(1).max(255),
});

const isGame = (v: string): v is ScreenGame => (SCREEN_GAMES as string[]).includes(v);

export function registerScreenGameRoutes(app: Express, deps: ExecutorDeps): void {
  app.get(
    '/screen-games/catch',
    asyncHandler(async (_req, res) => {
      const [settings, spawn, top, blocks] = await Promise.all([
        repo.getScreenSettings(deps.db, 'catch'),
        repo.getOpenSpawn(deps.db),
        repo.topCatchers(deps.db),
        repo.listBlocks(deps.db),
      ]);
      res.json({ settings, spawn, top, blocks });
    }),
  );

  app.get(
    '/screen-games/catch/pokedex/:platform/:userId',
    asyncHandler(async (req, res) => {
      res.json(await repo.getPokedex(deps.db, req.params.platform, req.params.userId));
    }),
  );

  app.post(
    '/screen-games/catch/spawn',
    asyncHandler(async (_req, res) => {
      const settings = await repo.getScreenSettings(deps.db, 'catch');
      if (!settings.enabled) return res.status(409).json({ error: 'catching is switched off' });
      const spawn = await spawnRandom(deps);
      if (!spawn) return res.status(409).json({ error: 'one is already out' });
      res.json(spawn);
    }),
  );

  app.get(
    '/screen-games/drop',
    asyncHandler(async (_req, res) => {
      const settings = await repo.getScreenSettings(deps.db, 'drop');
      const [best, blocks] = await Promise.all([
        repo.bestToday(deps.db, dayIn(settings.timezone)),
        repo.listBlocks(deps.db),
      ]);
      res.json({ settings, best, blocks });
    }),
  );

  app.get(
    '/screen-games/avatars',
    asyncHandler(async (_req, res) => {
      const settings = await repo.getScreenSettings(deps.db, 'avatars');
      const [avatars, blocks] = await Promise.all([
        repo.avatarsOnScreen(deps.db, settings.idleMinutes, settings.maxOnScreen),
        repo.listBlocks(deps.db),
      ]);
      res.json({ settings, avatars, blocks });
    }),
  );

  app.put(
    '/screen-games/:game/settings',
    asyncHandler(async (req, res) => {
      const { game } = req.params;
      if (!isGame(game)) return res.status(404).json({ error: 'unknown game' });
      res.json(await repo.setScreenSettings(deps.db, game, req.body));
    }),
  );

  app.post(
    '/screen-games/blocks',
    validate(blockSchema),
    asyncHandler(async (req, res) => {
      await repo.blockViewer(deps.db, req.body.platform, req.body.viewer, null);
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/screen-games/blocks/:id',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be an integer' });
      res.json({ removed: await repo.removeBlock(deps.db, id) });
    }),
  );
}
