/**
 * REST API of game effects: the dashboard page, the public menu (through public-api) and the guest
 * pages (also through public-api). See docs/features/game-effects.md.
 */
import { createHash, randomBytes } from 'node:crypto';
import { hasTwitchScope } from '@streamtool/db';
import {
  asyncHandler,
  definitionProblem,
  EFFECT_LEVELS,
  type EffectDefinition,
  findGamePack,
  GAME_PACKS,
  type GameConnector,
  isPlayerName,
  resolveValues,
} from '@streamtool/shared';
import type { Express, Response } from 'express';
import { z } from 'zod';
import type { ExecutorDeps } from '../executor.js';
import * as guests from '../game-effects/guests.js';
import type { Effect } from '../game-effects/rules.js';
import { gameEffects } from '../game-effects/service.js';
import * as store from '../game-effects/store.js';
import { validate } from '../validation.js';

const LINK_STATUS_KEY = 'streamtool:game-link:';

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  allowOffline: z.boolean().optional(),
  activeGameId: z.number().int().positive().nullable().optional(),
  target: z.enum(['me', 'guest', 'both']).optional(),
  maxParallel: z.number().int().min(1).max(10).optional(),
  maxQueue: z.number().int().min(1).max(500).optional(),
  maxWaitSeconds: z.number().int().min(30).max(7200).optional(),
  pointsPerBit: z.number().min(0).max(10_000).optional(),
  pointsPerTip: z.number().min(0).max(1_000_000).optional(),
  pointsPerSub: z.number().int().min(0).max(1_000_000).optional(),
  chatReplies: z.boolean().optional(),
  publicUrl: z
    .url({ protocol: /^https?$/ })
    .transform((u) => u.replace(/\/+$/, ''))
    .nullable()
    .optional(),
});

const gameSchema = z.object({
  packId: z.string().min(1).max(64),
  name: z.string().trim().max(100).optional(),
  connectorRef: z.string().trim().max(100).nullable().optional(),
  playerName: z.string().trim().max(64).nullable().optional(),
});

const price = z.number().int().min(0).max(100_000_000).nullable();
const effectFields = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200),
  kind: z.enum(['good', 'bad', 'neutral']),
  enabled: z.boolean(),
  pricePoints: price,
  priceBits: z.number().int().min(1).max(1_000_000).nullable(),
  priceTip: z.number().positive().max(100_000).nullable(),
  rewardTitle: z.string().trim().min(1).max(100).nullable(),
  giftName: z.string().trim().min(1).max(100).nullable(),
  onSub: z.boolean(),
  onGiftSubs: z.number().int().min(1).max(1000).nullable(),
  cooldownSeconds: z.number().int().min(0).max(86_400),
  durationSeconds: z.number().int().min(0).max(3600),
  viewerLimit: z.number().int().min(1).max(1000).nullable(),
  minLevel: z.enum(EFFECT_LEVELS as [string, ...string[]]),
  guestAllowed: z.boolean(),
  values: z.record(z.string(), z.union([z.string(), z.number()])),
  definition: z.record(z.string(), z.unknown()),
});
const newEffectSchema = effectFields.partial().extend({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'small letters, numbers and _'),
  name: z.string().trim().min(1).max(60),
  definition: z.record(z.string(), z.unknown()),
});

const askSchema = z.object({
  platform: z.string().min(1).max(32),
  userId: z.string().min(1).max(255),
  username: z.string().min(1).max(255),
  displayName: z.string().max(255).optional(),
  effectId: z.number().int().positive(),
  choice: z.string().max(64).optional(),
  /** Made by the page per click, so a repeated request does not pay twice. */
  requestKey: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
});

const guestSchema = z.object({
  login: z.string().trim().min(1).max(200),
  playerName: z.string().trim().max(64).nullable().optional(),
  regular: z.boolean().optional(),
});
const inviteSchema = z.object({ hours: z.number().int().min(1).max(168) });
const tokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

/** What is wrong with an effect after an edit, checked against its game. */
function effectProblem(effect: Effect, game: store.Game): string | null {
  const pack = findGamePack(game.packId);
  const definition = store.definitionOf(effect, game);
  if (!pack || !definition) return 'this version of Croft does not know the effect';
  if (!effect.definition) {
    const timed = pack.effects.find((e) => e.key === effect.key)?.durationSeconds ?? 0;
    if (timed > 0 !== effect.durationSeconds > 0) {
      return timed > 0
        ? 'this effect needs a length of at least 1 second'
        : 'this effect is instant, its length has to stay 0';
    }
  }
  const problem = definitionProblem(
    definition,
    game.connector as GameConnector,
    effect.durationSeconds,
  );
  if (problem) return problem;
  try {
    resolveValues(definition.params ?? [], {}, effect.values, pack.playerPattern);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

export function registerGameEffectRoutes(app: Express, { db, publisher }: ExecutorDeps): void {
  const engine = gameEffects(db, publisher);
  const bad = (res: Response, error: string, status = 400) => res.status(status).json({ error });

  // --- Dashboard ---

  app.get(
    '/game-effects',
    asyncHandler(async (_req, res) => {
      const [settings, games, all, recent, blocks] = await Promise.all([
        store.getSettings(db),
        store.listGames(db),
        guests.listGuests(db),
        store.listRecent(db, 50),
        store.listBlocks(db),
      ]);
      const active = games.find((g) => g.id === settings.activeGameId);
      const effects = active ? await store.listEffects(db, active.id) : [];
      const links = await Promise.all(games.map((g) => publisher.get(`${LINK_STATUS_KEY}${g.id}`)));
      const since = (await store.liveSince(db)) ?? new Date(Date.now() - 12 * 3600_000);
      res.json({
        settings,
        live: (await store.liveSince(db)) !== null,
        canReturnChannelPoints: await hasTwitchScope(db, 'channel:manage:redemptions'),
        packs: GAME_PACKS.map((p) => ({
          id: p.id,
          name: p.name,
          connector: p.connector,
          note: p.note,
          playerHelp: p.playerHelp,
          needsPlayer: p.needsPlayer,
          effects: p.effects.length,
        })),
        games: games.map(({ linkTokenHash, ...g }, i) => ({
          ...g,
          hasToken: linkTokenHash !== null,
          link: links[i] ? JSON.parse(links[i]) : null,
        })),
        effects: active
          ? effects.map((e) => ({
              ...e,
              own: e.definition !== null,
              definition: store.definitionOf(e, active),
            }))
          : [],
        requests: recent.map((r) => ({
          id: r.id,
          effectName: r.effectName,
          shownName: r.shownName,
          platform: r.platform,
          guestId: r.guestId,
          method: r.method,
          paidAmount: r.paidAmount,
          status: r.status,
          starting: r.status === 'queued' && r.phase !== null,
          undoing: r.undoState === 'due',
          error: r.error,
          refundState: r.refundState,
          refundKind: r.refundKind,
          refundPoints: r.refundPoints,
          createdAt: r.createdAt,
          endsAt: r.endsAt,
        })),
        guests: all.map(guests.guestView),
        totals: await store.chatTotals(db, since),
        blocks,
      });
    }),
  );

  app.put(
    '/game-effects/settings',
    validate(settingsSchema),
    asyncHandler(async (req, res) => {
      const { activeGameId } = req.body;
      if (activeGameId && !(await store.getGame(db, activeGameId))) return bad(res, 'unknown game');
      const saved = await store.updateSettings(db, req.body);
      void engine.kick();
      res.json(saved);
    }),
  );

  app.post(
    '/game-effects/pause',
    validate(z.object({ paused: z.boolean() })),
    asyncHandler(async (req, res) => {
      await engine.setPaused(req.body.paused);
      res.json({ paused: req.body.paused });
    }),
  );

  app.post(
    '/game-effects/games',
    validate(gameSchema),
    asyncHandler(async (req, res) => {
      const pack = findGamePack(req.body.packId);
      if (!pack) return bad(res, 'unknown game');
      const { playerName } = req.body;
      if (playerName && !isPlayerName(playerName, pack.playerPattern)) {
        return bad(res, `Player name: ${pack.playerHelp}`);
      }
      const { linkTokenHash: _hash, ...game } = await store.addGame(db, req.body);
      res.status(201).json(game);
    }),
  );

  app.put(
    '/game-effects/games/:id',
    validate(gameSchema.omit({ packId: true })),
    asyncHandler(async (req, res) => {
      const game = await store.getGame(db, Number(req.params.id));
      const pack = game && findGamePack(game.packId);
      if (!game || !pack) return bad(res, 'not found', 404);
      const { playerName } = req.body;
      if (playerName && !isPlayerName(playerName, pack.playerPattern)) {
        return bad(res, `Player name: ${pack.playerHelp}`);
      }
      await store.updateGame(db, game.id, { ...req.body, name: req.body.name || game.name });
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/game-effects/games/:id',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if ((await store.countOpen(db, { gameId: id })) > 0) {
        return bad(res, 'Effects of this game are still waiting or running.', 409);
      }
      await store.deleteGame(db, id);
      res.status(204).end();
    }),
  );

  app.post(
    '/game-effects/games/:id/check',
    asyncHandler(async (req, res) => {
      res.json(await engine.check(Number(req.params.id)));
    }),
  );

  // The token a mod or the key press helper connects with. Shown once; an old one stops working.
  app.post(
    '/game-effects/games/:id/token',
    asyncHandler(async (req, res) => {
      const game = await store.getGame(db, Number(req.params.id));
      if (!game) return bad(res, 'not found', 404);
      if (game.connector !== 'mod' && game.connector !== 'keys') {
        return bad(res, 'This game does not connect with a token.');
      }
      const token = randomBytes(32).toString('base64url');
      const linkTokenHash = createHash('sha256').update(token).digest('hex');
      await store.updateGame(db, game.id, { linkTokenHash });
      res.json({ token });
    }),
  );

  // Takes over the effect list a connected mod announced. New effects start switched off.
  app.post(
    '/game-effects/games/:id/import',
    asyncHandler(async (req, res) => {
      const game = await store.getGame(db, Number(req.params.id));
      if (game?.connector !== 'mod') return bad(res, 'not found', 404);
      const raw = await publisher.get(`${LINK_STATUS_KEY}${game.id}:effects`);
      if (!raw) return bad(res, 'The mod has not sent an effect list yet.', 409);
      let added = 0;
      for (const e of JSON.parse(raw)) {
        const row = await store.insertEffect(db, { ...e, gameId: game.id, enabled: false });
        if (row) added += 1;
      }
      res.json({ added });
    }),
  );

  app.post(
    '/game-effects/games/:id/effects',
    validate(newEffectSchema),
    asyncHandler(async (req, res) => {
      const game = await store.getGame(db, Number(req.params.id));
      const pack = game && findGamePack(game.packId);
      if (!game || !pack) return bad(res, 'not found', 404);
      const problem = definitionProblem(
        req.body.definition as EffectDefinition,
        game.connector as GameConnector,
        req.body.durationSeconds ?? 0,
      );
      if (problem) return bad(res, problem);
      const row = await store.insertEffect(db, { ...req.body, gameId: game.id });
      if (!row) return bad(res, 'There is already an effect with that key.', 409);
      res.status(201).json(row);
    }),
  );

  app.put(
    '/game-effects/effects/:id',
    validate(effectFields.partial()),
    asyncHandler(async (req, res) => {
      const effect = await store.getEffect(db, Number(req.params.id));
      const game = effect && (await store.getGame(db, effect.gameId));
      if (!effect || !game) return bad(res, 'not found', 404);
      if (req.body.definition && !effect.definition) {
        return bad(res, 'The commands of a pack effect cannot be changed. Add your own effect.');
      }
      const problem = effectProblem({ ...effect, ...req.body }, game);
      if (problem) return bad(res, problem);
      res.json(await store.updateEffect(db, effect.id, req.body));
    }),
  );

  app.delete(
    '/game-effects/effects/:id',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if ((await store.countOpen(db, { effectId: id })) > 0) {
        return bad(res, 'This effect is still waiting or running.', 409);
      }
      await store.deleteEffect(db, id);
      res.status(204).end();
    }),
  );

  app.post(
    '/game-effects/effects/:id/test',
    asyncHandler(async (req, res) => {
      res.json(await engine.test(Number(req.params.id)));
    }),
  );

  app.post(
    '/game-effects/requests/:id/cancel',
    asyncHandler(async (req, res) => {
      if (!(await engine.cancel(Number(req.params.id)))) {
        return bad(res, 'That effect can not be taken back any more.', 409);
      }
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/game-effects/blocks/:id',
    asyncHandler(async (req, res) => {
      await store.unblock(db, Number(req.params.id));
      res.status(204).end();
    }),
  );

  // --- Viewer menu (public-api) ---

  app.get(
    '/game-effects/menu',
    asyncHandler(async (_req, res) => {
      res.json(await engine.menu());
    }),
  );

  app.post(
    '/game-effects/ask',
    validate(askSchema),
    asyncHandler(async (req, res) => {
      const { platform, userId, username, displayName, effectId, choice, requestKey } = req.body;
      const effect = await store.getEffect(db, effectId);
      const settings = await store.getSettings(db);
      if (!effect || effect.gameId !== settings.activeGameId) {
        return res.status(400).json({ ok: false, error: 'That effect is not on the menu.' });
      }
      const who = { platform, userId, level: 'everyone' as const };
      const answer = await engine.ask(
        {
          ...who,
          username,
          displayName: displayName || username,
          level: await engine.knownLevel(who),
        },
        [effect.key, ...(choice ? [choice] : [])],
        `web:${platform}:${userId}:${requestKey}`,
      );
      res
        .status(answer.ok ? 200 : 400)
        .json(answer.ok ? answer : { ok: false, error: answer.message });
    }),
  );

  // --- Guests: dashboard side ---

  const guestErrors =
    (handler: Parameters<typeof asyncHandler>[0]): Parameters<typeof asyncHandler>[0] =>
    async (req, res) => {
      try {
        await handler(req, res);
      } catch (err) {
        if (!(err instanceof guests.GuestError)) throw err;
        res.status(400).json({ ok: false, error: err.message });
      }
    };

  app.post(
    '/game-effects/guests',
    validate(guestSchema),
    asyncHandler(
      guestErrors(async (req, res) => {
        res.status(201).json(guests.guestView(await guests.startSession(db, req.body)));
      }),
    ),
  );

  app.put(
    '/game-effects/guests/:id',
    validate(guestSchema.omit({ login: true })),
    asyncHandler(
      guestErrors(async (req, res) => {
        await guests.updateGuest(db, Number(req.params.id), req.body);
        res.json({ ok: true });
      }),
    ),
  );

  app.post(
    '/game-effects/guests/:id/invite',
    validate(inviteSchema),
    asyncHandler(
      guestErrors(async (req, res) => {
        res.json(await guests.createInvite(db, Number(req.params.id), req.body.hours));
      }),
    ),
  );

  app.post(
    '/game-effects/guests/:id/end',
    validate(z.object({ forget: z.boolean() })),
    asyncHandler(async (req, res) => {
      await engine.endGuest(Number(req.params.id), req.body.forget);
      res.json({ ok: true });
    }),
  );

  // --- Guests: their own pages (public-api). The token in the body is the permission. ---

  app.post(
    '/game-effects/invite/read',
    validate(tokenSchema.extend({ state: z.string().min(16).max(100) })),
    asyncHandler(
      guestErrors(async (req, res) => {
        const invite = await guests.readInvite(db, req.body.token, req.body.state);
        if (!invite) return bad(res, 'This invite was already used or has expired.', 404);
        res.json(invite);
      }),
    ),
  );

  app.post(
    '/game-effects/invite/accept',
    validate(tokenSchema.extend({ code: z.string().min(1).max(500) })),
    asyncHandler(
      guestErrors(async (req, res) => {
        res.json({ manageToken: await guests.acceptInvite(db, req.body.token, req.body.code) });
      }),
    ),
  );

  app.post(
    '/game-effects/guest-page/read',
    validate(tokenSchema),
    asyncHandler(async (req, res) => {
      const guest = await guests.guestByManageToken(db, req.body.token);
      if (!guest) return bad(res, 'This sharing has ended.', 404);
      res.json(guests.guestView(guest));
    }),
  );

  app.post(
    '/game-effects/guest-page/stop',
    validate(tokenSchema),
    asyncHandler(async (req, res) => {
      const guest = await guests.guestByManageToken(db, req.body.token);
      if (!guest) return bad(res, 'This sharing has ended.', 404);
      await engine.endGuest(guest.id, true);
      res.json({ ok: true });
    }),
  );
}
