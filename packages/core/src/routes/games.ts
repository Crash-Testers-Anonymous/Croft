/** Points games dashboard API: switches and settings, starting and stopping, prize wheels. */
import { randomUUID } from 'node:crypto';
import { gameRounds, prizeWheels } from '@streamtool/db';
import {
  asyncHandler,
  GAMES,
  type GameId,
  isGameId,
  MAX_CUSTOM_EMOTES,
  MAX_WHEEL_ENTRIES,
  MAX_WHEEL_LABEL,
  publicRound,
  type StreamEvent,
  WHEEL_SOURCES,
} from '@streamtool/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { ExecutorDeps } from '../executor.js';
import { startBoss } from '../games/boss.js';
import { cancelGame, listSettings, saveSettings } from '../games/control.js';
import { GUESS_GAMES, type GuessGame, startGuessGame } from '../games/guess.js';
import { spinWheel } from '../games/wheel.js';
import { validate } from '../validation.js';

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  values: z.record(z.string(), z.number()).optional(),
  emotes: z
    .array(z.object({ name: z.string().trim().min(1).max(40), url: z.url().max(500) }))
    .max(MAX_CUSTOM_EMOTES)
    .optional(),
});

const wheelSchema = z.object({
  name: z.string().trim().min(1).max(40),
  source: z.enum(WHEEL_SOURCES),
  entries: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(MAX_WHEEL_LABEL),
        weight: z.number().int().min(1).max(10_000),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        actionId: z.number().int().positive().nullable(),
      }),
    )
    .max(MAX_WHEEL_ENTRIES),
  actionId: z.number().int().positive().nullable(),
});

/** Who a game started from the dashboard belongs to: no viewer, so nobody is charged or paid. */
function dashboardEvent(): StreamEvent {
  return {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: 'internal',
    type: 'chat.command',
    source: { userId: 'system', username: 'dashboard', displayName: 'Dashboard' },
    data: {},
  };
}

export function registerGameRoutes(app: Express, deps: ExecutorDeps): void {
  const gameDeps = { db: deps.db, publisher: deps.publisher };

  /** Express params are strings; 404 for anything that is not one of the games. */
  const game = (req: Request, res: Response): GameId | null => {
    const id = String(req.params.game);
    if (isGameId(id)) return id;
    res.status(404).json({ error: 'unknown game' });
    return null;
  };

  app.get(
    '/games',
    asyncHandler(async (_req, res) => {
      const [settings, open] = await Promise.all([
        listSettings(gameDeps),
        deps.db
          .select()
          .from(gameRounds)
          .where(inArray(gameRounds.status, ['open', 'queued']))
          .orderBy(asc(gameRounds.id)),
      ]);
      res.json({ settings, running: open.map(publicRound) });
    }),
  );

  app.put(
    '/games/:game',
    validate(settingsSchema),
    asyncHandler(async (req, res) => {
      const id = game(req, res);
      if (id) res.json(await saveSettings(gameDeps, id, req.body));
    }),
  );

  app.post(
    '/games/:game/start',
    asyncHandler(async (req, res) => {
      const id = game(req, res);
      if (!id) return;
      const event = dashboardEvent();
      const result = GUESS_GAMES.includes(id as GuessGame)
        ? await startGuessGame(gameDeps, event, id as GuessGame)
        : id === 'boss'
          ? await startBoss(gameDeps, event, String(req.body?.name ?? ''))
          : { ok: false, error: `${GAMES[id].title} is started from chat.` };
      res.status(result.ok ? 200 : 409).json(result);
    }),
  );

  app.post(
    '/games/:game/cancel',
    asyncHandler(async (req, res) => {
      const id = game(req, res);
      if (id) res.json({ cancelled: await cancelGame(gameDeps, id) });
    }),
  );

  app.get(
    '/wheels',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(prizeWheels).orderBy(asc(prizeWheels.id)));
    }),
  );

  const saveWheel = async (res: Response, save: () => Promise<unknown[]>) => {
    try {
      const [row] = await save();
      if (row) res.json(row);
      else res.status(404).json({ error: 'no such wheel' });
    } catch (err) {
      const { code, cause } = err as { code?: string; cause?: { code?: string } };
      if ((code ?? cause?.code) !== '23505') throw err;
      res.status(409).json({ error: 'A wheel with that name already exists.' });
    }
  };

  // Who the raffle wheels have picked, newest first.
  app.get(
    '/wheels/winners',
    asyncHandler(async (_req, res) => {
      const rows = await deps.db
        .select()
        .from(gameRounds)
        .where(
          and(
            eq(gameRounds.game, 'wheel'),
            eq(gameRounds.status, 'done'),
            sql`${gameRounds.secret}->>'entrant' IS NOT NULL`,
          ),
        )
        .orderBy(desc(gameRounds.id))
        .limit(10);
      res.json(
        rows.map((r) => ({
          ...(r.secret.entrant as object),
          roundId: r.id,
          wheel: String(r.state.wheel),
          wonAt: r.endedAt,
        })),
      );
    }),
  );

  app.post(
    '/wheels',
    validate(wheelSchema),
    asyncHandler((req, res) =>
      saveWheel(res, () => deps.db.insert(prizeWheels).values(req.body).returning()),
    ),
  );

  app.put(
    '/wheels/:id',
    validate(wheelSchema),
    asyncHandler((req, res) =>
      saveWheel(res, () =>
        deps.db
          .update(prizeWheels)
          .set(req.body)
          .where(eq(prizeWheels.id, Number(req.params.id) || 0))
          .returning(),
      ),
    ),
  );

  app.delete(
    '/wheels/:id',
    asyncHandler(async (req, res) => {
      await deps.db.delete(prizeWheels).where(eq(prizeWheels.id, Number(req.params.id) || 0));
      res.json({ ok: true });
    }),
  );

  app.post(
    '/wheels/:id/spin',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(404).json({ error: 'no such wheel' });
        return;
      }
      const result = await spinWheel(gameDeps, dashboardEvent(), { id });
      res.status(result.ok ? 200 : 409).json(result);
    }),
  );
}
