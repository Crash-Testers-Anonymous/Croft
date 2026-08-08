import { randomUUID } from 'node:crypto';
import {
  actionSteps,
  actions,
  pingDb,
  platformAccounts,
  plugins,
  scheduledTriggers,
  triggers,
} from '@streamtool/db';
import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  intEnv,
  JSON_API_CSP,
  redisRateLimit,
  requireServiceToken,
  resolveServiceToken,
  type StreamEvent,
  securityHeaders,
} from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { listCommands } from './commands.js';
import { findDangerousRegexPatterns } from './conditions.js';
import { LOGGED_EVENT_TYPES } from './event-log.js';
import { type ExecutorDeps, runActionById } from './executor.js';
import { listActionStepManifests } from './plugins/registry.js';
import { publishActionsChanged, publishCommand, tryAcquireCooldown } from './redis.js';
import * as repo from './repo.js';
import { invalidateActionCache } from './repo.js';

const log = createLogger('core');

/** Any write that can change what loadEnabledEventActions returns must invalidate both this
 * process's cache and every other core replica's (see repo.ts / redis.ts). */
async function invalidateActions(deps: ExecutorDeps): Promise<void> {
  invalidateActionCache();
  await publishActionsChanged(deps.publisher);
}

// Reserved trigger id for the song-request cooldown — song requests aren't tied to a
// user-authored trigger, but reuse the same variables-backed cooldown mechanism.
const SONG_REQUEST_COOLDOWN_TRIGGER_ID = -1;
const SONG_REQUEST_COST = Number(process.env.SONG_REQUEST_COST ?? 0);
const SONG_REQUEST_COOLDOWN_MS = Number(process.env.SONG_REQUEST_COOLDOWN_MS ?? 0);

// H6 in the engineering review: live-verified 300 concurrent authenticated requests to
// /commands all returned 200 with no throttling — one buggy integration or a leaked SERVICE_TOKEN
// could saturate the only service holding business logic. /health and /ready are NOT behind this
// (added after requireServiceToken below, same as that middleware's own public-paths exemption)
// — throttling health checks would cause false unready states, same reasoning H6 itself notes
// for why public-api's limiter already exempts them.
const RATE_LIMIT_WINDOW_MS = intEnv('CORE_RATE_LIMIT_WINDOW_MS', 60_000);
const RATE_LIMIT_MAX = intEnv('CORE_RATE_LIMIT_MAX', 600);

export function createHttpApp(deps: ExecutorDeps): Express {
  const app = express();
  app.use(securityHeaders({ contentSecurityPolicy: JSON_API_CSP }));
  app.use(requireServiceToken(resolveServiceToken(), { serviceName: 'core' }));
  app.use(
    redisRateLimit({
      redis: deps.publisher,
      windowMs: RATE_LIMIT_WINDOW_MS,
      max: RATE_LIMIT_MAX,
      keyPrefix: 'streamtool:ratelimit:core',
      logger: log,
    }),
  );
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ service: 'core', status: 'ok' }));

  // Dependency-aware: unlike /health, this fails (503) if Postgres or Redis is unreachable, so
  // k8s stops routing traffic to a replica that's up but can't actually process events or serve
  // most routes. See packages/shared/src/readiness.ts and the Helm chart's readinessProbe.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => deps.publisher.ping() },
    ]),
  );

  // --- Actions / triggers / action steps ---

  app.get(
    '/actions',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(actions));
    }),
  );

  app.post(
    '/actions',
    asyncHandler(async (req, res) => {
      const [row] = await deps.db
        .insert(actions)
        .values({ name: req.body.name, enabled: req.body.enabled ?? true })
        .returning();
      await invalidateActions(deps);
      res.status(201).json(row);
    }),
  );

  app.post(
    '/actions/:id',
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const [row] = await deps.db
        .update(actions)
        .set({
          name: req.body.name,
          enabled: req.body.enabled,
          description: req.body.description,
          updatedAt: new Date(),
        })
        .where(eq(actions.id, id))
        .returning();
      await invalidateActions(deps);
      res.json(row);
    }),
  );

  app.delete(
    '/actions/:id',
    asyncHandler(async (req, res) => {
      await deps.db.delete(actions).where(eq(actions.id, Number(req.params.id)));
      await invalidateActions(deps);
      res.status(204).end();
    }),
  );

  app.get(
    '/actions/:id',
    asyncHandler(async (req, res) => {
      const [row] = await deps.db
        .select()
        .from(actions)
        .where(eq(actions.id, Number(req.params.id)));
      if (!row) {
        res.status(404).json({ error: 'not found' });
        return;
      }
      res.json(row);
    }),
  );

  app.get(
    '/actions/:id/trigger',
    asyncHandler(async (req, res) => {
      const actionId = Number(req.params.id);
      const [trigger] = await deps.db
        .select()
        .from(triggers)
        .where(eq(triggers.actionId, actionId));
      if (!trigger) {
        res.json(null);
        return;
      }
      const [scheduled] = await deps.db
        .select()
        .from(scheduledTriggers)
        .where(eq(scheduledTriggers.actionId, actionId));
      res.json({ ...trigger, scheduled: scheduled ?? null });
    }),
  );

  app.get(
    '/actions/:id/steps',
    asyncHandler(async (req, res) => {
      res.json(await repo.loadActionSteps(deps.db, Number(req.params.id)));
    }),
  );

  app.put(
    '/actions/:id/steps',
    asyncHandler(async (req, res) => {
      const actionId = Number(req.params.id);
      await deps.db.delete(actionSteps).where(eq(actionSteps.actionId, actionId));
      const steps =
        (req.body.steps as Array<{ stepType: string; params: Record<string, unknown> }>) ?? [];
      if (steps.length > 0) {
        await deps.db.insert(actionSteps).values(
          steps.map((step, position) => ({
            actionId,
            position,
            stepType: step.stepType,
            params: step.params ?? {},
          })),
        );
      }
      await invalidateActions(deps);
      res.json(await repo.loadActionSteps(deps.db, actionId));
    }),
  );

  app.put(
    '/actions/:id/trigger',
    asyncHandler(async (req, res) => {
      const dangerous = findDangerousRegexPatterns(req.body.conditionTree);
      if (dangerous.length > 0) {
        res.status(400).json({
          error: `refusing to save a regex pattern that looks catastrophic to backtrack: ${dangerous[0]}`,
        });
        return;
      }

      const actionId = Number(req.params.id);
      const existing = await deps.db
        .select()
        .from(triggers)
        .where(eq(triggers.actionId, actionId))
        .limit(1);
      const values = {
        actionId,
        triggerType: req.body.triggerType ?? 'event',
        conditionTree: req.body.conditionTree,
        cooldownMs: req.body.cooldownMs ?? 0,
        cooldownScope: req.body.cooldownScope ?? 'global',
        channelPointCost: req.body.channelPointCost,
      };
      const row = existing[0]
        ? (
            await deps.db
              .update(triggers)
              .set(values)
              .where(eq(triggers.id, existing[0].id))
              .returning()
          )[0]
        : (await deps.db.insert(triggers).values(values).returning())[0];

      if (values.triggerType === 'timer') {
        await deps.db
          .insert(scheduledTriggers)
          .values({
            actionId,
            intervalMs: req.body.intervalMs,
            cronExpr: req.body.cronExpr,
            enabled: true,
          })
          .onConflictDoNothing();
      }
      await invalidateActions(deps);
      res.json(row);
    }),
  );

  // --- Chat commands (derived from actions/triggers, see commands.ts) ---

  app.get(
    '/commands',
    asyncHandler(async (_req, res) => {
      res.json(await listCommands(deps.db));
    }),
  );

  // --- Test-fire: manually trigger an action, for the Dashboard's test button ---

  app.post(
    '/actions/:id/test-fire',
    asyncHandler(async (req, res) => {
      const syntheticEvent: StreamEvent = {
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        platform: 'internal',
        type: 'chat.command',
        source: { userId: 'test-fire', username: 'test-fire', displayName: 'Test Fire' },
        data: req.body.data ?? {},
      };
      await runActionById(Number(req.params.id), syntheticEvent, deps);
      res.json({ ok: true });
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

  // --- Stream info ---

  // Backs the dashboard Overview page's "Quick settings" panel — fires stream.update_info (see
  // plugins/dispatch.ts) to every connected Twitch/YouTube streamer account, the same dispatch
  // step an action's stream.update_info step already uses, just reachable directly instead of
  // only through an action. Title-only for now: title is a plain string on every platform, but
  // category/game is a platform-specific ID (Twitch category ID vs YouTube category ID) with no
  // shared lookup UI yet — out of scope here, see the backlog doc.
  app.post(
    '/stream/title',
    asyncHandler(async (req, res) => {
      const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
      if (!title) {
        res.status(400).json({ error: 'title is required.' });
        return;
      }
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

  // --- Variables ---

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
    asyncHandler(async (req, res) => {
      const scope = req.params.scope as 'global' | 'user';
      await repo.setVariable(deps.db, scope, req.params.key, req.body.value, req.body.userId);
      res.json({ ok: true });
    }),
  );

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
    asyncHandler(async (req, res) => {
      const { platform, userId, username } = req.body as {
        platform?: string;
        userId?: string;
        username?: string;
      };
      if (!platform || !userId || !username) {
        res.status(400).json({ ok: false, error: 'platform, userId, and username are required.' });
        return;
      }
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

  // --- Counters (deaths, wins, or anything else a streamer wants to track) ---

  app.get(
    '/counters',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listCountersWithValues(deps.db));
    }),
  );

  app.post(
    '/counters',
    asyncHandler(async (req, res) => {
      const { name, resetOnGameChange } = req.body as {
        name?: string;
        resetOnGameChange?: boolean;
      };
      if (!name?.trim()) {
        res.status(400).json({ error: 'name is required.' });
        return;
      }
      const row = await repo.createCounter(deps.db, name.trim(), Boolean(resetOnGameChange));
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
    asyncHandler(async (req, res) => {
      const delta = Number(req.body.delta);
      if (!Number.isFinite(delta) || delta === 0) {
        res.status(400).json({ error: 'delta must be a non-zero number' });
        return;
      }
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

  // --- Song requests (alternate front door onto the same points system) ---

  app.get(
    '/songqueue',
    asyncHandler(async (_req, res) => {
      res.json(await repo.listSongQueue(deps.db));
    }),
  );

  app.post(
    '/songqueue',
    asyncHandler(async (req, res) => {
      const { platform, userId, username, query } = req.body as {
        platform?: string;
        userId?: string;
        username?: string;
        query?: string;
      };
      if (!platform || !userId || !username || !query) {
        res
          .status(400)
          .json({ ok: false, error: 'platform, userId, username, and query are required.' });
        return;
      }
      const acquired = await tryAcquireCooldown(
        deps.publisher,
        SONG_REQUEST_COOLDOWN_TRIGGER_ID,
        'per-user',
        userId,
        SONG_REQUEST_COOLDOWN_MS,
      );
      if (!acquired) {
        res.status(429).json({ ok: false, error: 'Song request cooldown active.' });
        return;
      }
      const result = await repo.addSongRequest(
        deps.db,
        platform,
        userId,
        username,
        query,
        SONG_REQUEST_COST,
      );
      res.status(result.ok ? 201 : 400).json(result);
    }),
  );

  app.post(
    '/loyalty/:platform/:userId/adjust',
    asyncHandler(async (req, res) => {
      const delta = Number(req.body.delta);
      if (!Number.isFinite(delta) || delta === 0) {
        res.status(400).json({ error: 'delta must be a non-zero number' });
        return;
      }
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

  // --- Plugin registry (consumed by the Dashboard's Actions + Plugins pages) ---

  app.get('/action-steps', (_req, res) => {
    res.json(listActionStepManifests());
  });

  // --- Raffle + poll dashboard API (Tier 3 D1) ---

  app.get(
    '/raffles/open',
    asyncHandler(async (_req, res) => {
      const raffle = await repo.getOpenRaffle(deps.db);
      const entries = raffle ? await repo.getRaffleEntries(deps.db, raffle.id) : [];
      res.json({ raffle, entries });
    }),
  );

  app.post(
    '/raffles',
    asyncHandler(async (req, res) => {
      const { name, winnerCount, subMultiplier, entryCost, durationSeconds } = req.body as {
        name?: string;
        winnerCount?: number;
        subMultiplier?: number;
        entryCost?: number | null;
        durationSeconds?: number | null;
      };
      const raffle = await repo.createRaffle(deps.db, {
        name: name ?? 'Raffle',
        winnerCount: Math.max(1, Math.floor(Number(winnerCount ?? 1))),
        subMultiplier: Math.max(1, Number(subMultiplier ?? 1)),
        entryCost: entryCost ?? null,
        durationSeconds: durationSeconds ?? null,
        endsAt: durationSeconds
          ? new Date(Date.now() + Math.max(0, Number(durationSeconds)) * 1000)
          : null,
        winnerMessage: null,
      });
      res.status(raffle ? 201 : 409).json(raffle ?? { error: 'A raffle is already open.' });
    }),
  );

  app.post(
    '/raffles/open/close',
    asyncHandler(async (_req, res) => {
      const raffle = await repo.getOpenRaffle(deps.db);
      if (!raffle) {
        res.status(404).json({ error: 'No open raffle.' });
        return;
      }
      const entries = await repo.getRaffleEntries(deps.db, raffle.id);
      const winners =
        entries.length > 0 ? repo.drawWeightedWinners(entries, raffle.winnerCount) : [];
      const closed = await repo.closeRaffle(deps.db, raffle.id);
      res.json({ raffle: closed, winners, entries });
    }),
  );

  app.post(
    '/raffles/open/cancel',
    asyncHandler(async (_req, res) => {
      const raffle = await repo.getOpenRaffle(deps.db);
      if (!raffle) {
        res.status(404).json({ error: 'No open raffle.' });
        return;
      }
      await repo.cancelRaffle(deps.db, raffle.id);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/raffles/history',
    asyncHandler(async (_req, res) => {
      res.json(await repo.getRafflesForHistory(deps.db));
    }),
  );

  app.get(
    '/polls/open',
    asyncHandler(async (_req, res) => {
      const poll = await repo.getOpenPoll(deps.db);
      const votes = poll ? await repo.getPollVotes(deps.db, poll.id) : [];
      res.json({ poll, votes });
    }),
  );

  app.post(
    '/polls',
    asyncHandler(async (req, res) => {
      const { question, options, subMultiplier, durationSeconds } = req.body as {
        question?: string;
        options?: string[];
        subMultiplier?: number;
        durationSeconds?: number | null;
      };
      const poll = await repo.createPoll(deps.db, {
        question: question ?? 'Poll',
        options: Array.isArray(options) ? options.map(String).filter(Boolean) : [],
        subMultiplier: Math.max(1, Number(subMultiplier ?? 1)),
        durationSeconds: durationSeconds ?? null,
        endsAt: durationSeconds
          ? new Date(Date.now() + Math.max(0, Number(durationSeconds)) * 1000)
          : null,
        allowMultiple: false,
      });
      res.status(poll ? 201 : 409).json(poll ?? { error: 'A poll is already open.' });
    }),
  );

  app.post(
    '/polls/open/close',
    asyncHandler(async (_req, res) => {
      const poll = await repo.getOpenPoll(deps.db);
      if (!poll) {
        res.status(404).json({ error: 'No open poll.' });
        return;
      }
      const votes = await repo.getPollVotes(deps.db, poll.id);
      const totals = repo.computePollResults(poll, votes);
      const closed = await repo.closePoll(deps.db, poll.id);
      res.json({ poll: closed, totals });
    }),
  );

  app.post(
    '/polls/open/cancel',
    asyncHandler(async (_req, res) => {
      const poll = await repo.getOpenPoll(deps.db);
      if (!poll) {
        res.status(404).json({ error: 'No open poll.' });
        return;
      }
      await repo.cancelPoll(deps.db, poll.id);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/polls/history',
    asyncHandler(async (_req, res) => {
      res.json(await repo.getPollsForHistory(deps.db));
    }),
  );

  // --- Game queue dashboard API (Tier 3 D4) ---

  app.get(
    '/queue',
    asyncHandler(async (_req, res) => {
      const [entries, config] = await Promise.all([
        repo.listQueue(deps.db),
        repo.getQueueConfig(deps.db),
      ]);
      res.json({ entries, config });
    }),
  );

  app.post(
    '/queue/next',
    asyncHandler(async (_req, res) => {
      const next = await repo.popNextInQueue(deps.db);
      res.json({ entry: next });
    }),
  );

  app.post(
    '/queue/remove',
    asyncHandler(async (req, res) => {
      const username = String((req.body as { username?: string }).username ?? '').trim();
      if (!username) {
        res.status(400).json({ error: 'username is required' });
        return;
      }
      const removed = await repo.removeFromQueue(deps.db, username);
      res.json({ removed });
    }),
  );

  app.post(
    '/queue/clear',
    asyncHandler(async (_req, res) => {
      const count = await repo.clearQueue(deps.db);
      res.json({ count });
    }),
  );

  app.post(
    '/queue/config',
    asyncHandler(async (req, res) => {
      const maxSize = Number((req.body as { maxSize?: number }).maxSize);
      if (!Number.isFinite(maxSize) || maxSize <= 0) {
        res.status(400).json({ error: 'maxSize must be a positive number' });
        return;
      }
      const config = await repo.updateQueueConfig(deps.db, { maxSize: Math.floor(maxSize) });
      res.json(config);
    }),
  );

  app.get(
    '/plugins',
    asyncHandler(async (_req, res) => {
      res.json(await deps.db.select().from(plugins));
    }),
  );

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this, an unhandled
  // rejection from any route above would terminate the process (see packages/twitch/src/http.ts).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error('http request failed', { error: err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
