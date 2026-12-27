/**
 * What every points game shares: settings, atomic spending, per-viewer limits, screening viewer
 * text before it can reach the screen, and talking to the overlay and chat.
 */
import { randomInt } from 'node:crypto';
import {
  type Database,
  events,
  gameEvents,
  gamePlays,
  gameRounds,
  gameSettings,
  loyaltyLedger,
  loyaltyPoints,
} from '@streamtool/db';
import {
  GAME_STATE_EVENT,
  GAMES,
  type GameId,
  type GameSettings,
  publicRound,
  recordLoyaltyPointsDelta,
  resolveGameSettings,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { findTrippedRule } from '../plugins/builtin/automod.js';
import { publishCommand } from '../redis.js';
import { getEnabledAutomodRules } from '../repo/automod.js';

export interface GameDeps {
  db: Database;
  publisher: Redis;
  /** Tests pin the clock and the dice; production leaves both unset. */
  now?: () => Date;
  random?: () => number;
}

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Round = typeof gameRounds.$inferSelect;

export const clock = (deps: GameDeps): Date => deps.now?.() ?? new Date();

/** Uniform in [0, 1), from the OS random source. */
export const roll = (deps: GameDeps): number => deps.random?.() ?? randomInt(0, 2 ** 32) / 2 ** 32;

export const rollBetween = (deps: GameDeps, min: number, max: number): number =>
  min + Math.floor(roll(deps) * (Math.max(min, max) - min + 1));

export function pickWeighted<T extends { weight: number }>(deps: GameDeps, items: T[]): number {
  const total = items.reduce((sum, i) => sum + i.weight, 0);
  let left = roll(deps) * total;
  for (let i = 0; i < items.length; i++) {
    left -= items[i].weight;
    if (left < 0) return i;
  }
  return items.length - 1;
}

export async function getSettings(db: Database | Tx, game: GameId): Promise<GameSettings> {
  const [row] = await db.select().from(gameSettings).where(eq(gameSettings.game, game)).limit(1);
  return resolveGameSettings(game, row);
}

// --- Viewers ---

export interface Viewer {
  platform: string;
  userId: string;
  username: string;
  displayName: string;
  userLevel: UserLevel;
}

/** Null for dashboard, timer and test-fire events: there is no viewer to charge or pay. */
export function viewerFrom(event: StreamEvent): Viewer | null {
  const { userId, username, displayName } = event.source;
  if (event.platform === 'internal' || !userId || userId === 'system') return null;
  return {
    platform: event.platform,
    userId,
    username: username || displayName || userId,
    displayName: displayName || username || userId,
    userLevel: (event.data as { userLevel?: UserLevel } | undefined)?.userLevel ?? 'everyone',
  };
}

/** True when no auto-moderation word rule objects to the text. The spam heuristics (caps,
 * symbols, length) are about chat messages, not names and one-word answers. */
export async function isScreenSafe(
  db: Database,
  text: string,
  userLevel: UserLevel = 'everyone',
): Promise<boolean> {
  const rules = (await getEnabledAutomodRules(db)).filter((r) => r.ruleType === 'word');
  return findTrippedRule(text, rules, userLevel) === null;
}

export const MAX_SCREEN_NAME = 32;

/** The only form of a viewer's name that may be drawn on stream. */
export async function screenName(db: Database, viewer: Viewer): Promise<string> {
  const name = viewer.displayName.slice(0, MAX_SCREEN_NAME);
  return (await isScreenSafe(db, name, viewer.userLevel)) ? name : 'A viewer';
}

const BLOCK_LOOKBACK_MS = 24 * 3600_000;

/** Banned, or in a timeout that has not run out, in the last day. */
export async function isBlocked(
  db: Database,
  viewer: { platform: string; userId: string },
  now: Date,
): Promise<boolean> {
  const [row] = await db
    .select({ type: events.type, data: events.data })
    .from(events)
    .where(
      and(
        inArray(events.type, ['ban', 'timeout']),
        eq(events.platform, viewer.platform),
        eq(events.sourceUserId, viewer.userId),
        gt(events.createdAt, new Date(now.getTime() - BLOCK_LOOKBACK_MS)),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(1);
  if (!row) return false;
  const endsAt = (row.data as { endsAt?: unknown } | null)?.endsAt;
  return row.type === 'ban' || typeof endsAt !== 'string' || new Date(endsAt) > now;
}

// --- Points ---

type Account = { platform: string; userId: string; username: string };

/**
 * Takes points only if the viewer has them: a conditional UPDATE (as redeemStoreItem does), so
 * two plays at once cannot both spend the same balance. The ledger row lands in the same
 * transaction.
 */
export async function spendPoints(
  tx: Tx,
  who: Account,
  amount: number,
  reason: string,
): Promise<boolean> {
  if (amount <= 0) return true;
  const updated = await tx
    .update(loyaltyPoints)
    .set({ balance: sql`${loyaltyPoints.balance} - ${amount}`, updatedAt: new Date() })
    .where(
      and(
        eq(loyaltyPoints.platform, who.platform),
        eq(loyaltyPoints.userId, who.userId),
        sql`${loyaltyPoints.balance} >= ${amount}`,
      ),
    )
    .returning({ balance: loyaltyPoints.balance });
  if (updated.length === 0) return false;
  await tx
    .insert(loyaltyLedger)
    .values({ platform: who.platform, userId: who.userId, delta: -amount, reason });
  recordLoyaltyPointsDelta(who.platform, reason, -amount);
  return true;
}

/** Pays a prize or a refund, with its ledger row. */
export async function creditPoints(
  tx: Tx,
  who: Account,
  amount: number,
  reason: string,
): Promise<void> {
  if (amount <= 0) return;
  await tx
    .insert(loyaltyPoints)
    // Named one by one: callers pass whole rows, and a game_players id must not become ours.
    .values({
      platform: who.platform,
      userId: who.userId,
      username: who.username,
      balance: amount,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [loyaltyPoints.platform, loyaltyPoints.userId],
      set: { balance: sql`${loyaltyPoints.balance} + ${amount}`, updatedAt: new Date() },
    });
  await tx
    .insert(loyaltyLedger)
    .values({ platform: who.platform, userId: who.userId, delta: amount, reason });
  recordLoyaltyPointsDelta(who.platform, reason, amount);
}

// --- Per-viewer limits ---

/**
 * False while the viewer is cooling down or has used up the hour. Holds a per-viewer lock until
 * the transaction ends, so simultaneous messages are counted one at a time.
 */
export async function withinLimits(
  tx: Tx,
  game: GameId,
  viewer: Viewer,
  settings: GameSettings,
  now: Date,
): Promise<boolean> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`${game}:${viewer.platform}:${viewer.userId}`}))`,
  );
  const { cooldownSeconds, maxPerHour } = settings.values;
  if (!cooldownSeconds && !maxPerHour) return true;
  const recent = await tx
    .select({ createdAt: gamePlays.createdAt })
    .from(gamePlays)
    .where(
      and(
        eq(gamePlays.game, game),
        eq(gamePlays.platform, viewer.platform),
        eq(gamePlays.userId, viewer.userId),
        gt(gamePlays.createdAt, new Date(now.getTime() - 3600_000)),
      ),
    )
    .orderBy(desc(gamePlays.createdAt));
  if (maxPerHour && recent.length >= maxPerHour) return false;
  return !recent[0] || now.getTime() - recent[0].createdAt.getTime() >= cooldownSeconds * 1000;
}

export async function recordPlay(tx: Tx, game: GameId, viewer: Viewer, now: Date): Promise<void> {
  await tx
    .insert(gamePlays)
    .values({ game, platform: viewer.platform, userId: viewer.userId, createdAt: now });
}

// --- Replays ---

/**
 * False when this event has already played this game. Claimed in the same transaction as the
 * play, so a play that rolls back can be tried again. `part` tells apart two plays that one
 * event is meant to make.
 */
export async function claimEvent(
  tx: Tx,
  game: GameId,
  event: StreamEvent,
  part = '',
): Promise<boolean> {
  const rows = await tx
    .insert(gameEvents)
    .values({ key: `${game}:${event.id}${part}` })
    .onConflictDoNothing()
    .returning();
  return rows.length > 0;
}

// --- Overlay and chat ---

export async function pushOverlay(
  publisher: Redis,
  game: GameId,
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: { overlay: GAMES[game].overlay, type, data },
  });
}

export async function pushRound(deps: GameDeps, round: Round): Promise<void> {
  await pushOverlay(deps.publisher, round.game as GameId, GAME_STATE_EVENT, publicRound(round));
}

/** Connectors that can post chat. TikTok has no send API; its viewers see the overlay. */
const CHAT_TARGETS: Record<string, string> = { twitch: 'twitch', youtube: 'youtube', kick: 'kick' };

/** Replies on the platform the event came from; a dashboard-started game tells all of them. */
export async function say(publisher: Redis, event: StreamEvent, message: string): Promise<void> {
  const targets =
    event.platform === 'internal' ? Object.values(CHAT_TARGETS) : [CHAT_TARGETS[event.platform]];
  const data = (event.data ?? {}) as { liveChatId?: string; broadcastId?: string };
  for (const target of targets) {
    if (!target) continue;
    await publishCommand(publisher, {
      target,
      type: 'chat.send',
      payload: {
        message: message.slice(0, 450),
        ...(target === 'youtube'
          ? { liveChatId: data.liveChatId, broadcastId: data.broadcastId }
          : {}),
      },
    });
  }
}

export const REFUSAL_COOLDOWN_MS = 30_000;
const refusals = new WeakMap<Redis, Map<string, number>>();

/** A "no" in chat, at most one per viewer per cooldown, so a spammed command is not echoed. */
export async function refuse(deps: GameDeps, event: StreamEvent, message: string): Promise<void> {
  const viewer = viewerFrom(event);
  if (viewer) {
    const told = refusals.get(deps.publisher) ?? new Map<string, number>();
    refusals.set(deps.publisher, told);
    const key = `${viewer.platform}:${viewer.userId}`;
    const now = clock(deps).getTime();
    if (now - (told.get(key) ?? 0) < REFUSAL_COOLDOWN_MS) return;
    if (told.size > 5000) told.clear();
    told.set(key, now);
  }
  await say(deps.publisher, event, message);
}

/** The part of the starting event worth keeping, to answer the right chat later. */
export function originOf(event: StreamEvent): StreamEvent {
  const { raw: _raw, ...rest } = event;
  return rest;
}

// --- Rounds ---

/** The open round of a lane, locked until the transaction ends: every change to a round goes
 * through this, so joins, attacks, guesses and the timer cannot interleave. */
export async function lockOpenRound(tx: Tx, lane: string): Promise<Round | null> {
  const [round] = await tx
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.lane, lane), eq(gameRounds.status, 'open')))
    .for('update');
  return round ?? null;
}

/** Null when the lane already has an open round (the partial unique index decides). */
export async function insertOpenRound(
  tx: Tx,
  values: Omit<typeof gameRounds.$inferInsert, 'status'>,
): Promise<Round | null> {
  const [row] = await tx
    .insert(gameRounds)
    .values({ ...values, status: 'open' })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

export async function updateRound(
  tx: Tx,
  id: number,
  patch: Partial<typeof gameRounds.$inferInsert>,
): Promise<Round> {
  const [row] = await tx.update(gameRounds).set(patch).where(eq(gameRounds.id, id)).returning();
  return row;
}

export function endRound(
  tx: Tx,
  round: Round,
  state: Record<string, unknown>,
  now: Date,
  status: 'done' | 'cancelled' = 'done',
): Promise<Round> {
  return updateRound(tx, round.id, {
    status,
    state: { ...round.state, ...state },
    endsAt: null,
    endedAt: now,
  });
}

/** When the game last finished, for the rest periods between boss fights and heists. */
export async function lastEndedAt(tx: Tx, game: GameId): Promise<Date | null> {
  const [row] = await tx
    .select({ endedAt: gameRounds.endedAt })
    .from(gameRounds)
    .where(and(eq(gameRounds.game, game), eq(gameRounds.status, 'done')))
    .orderBy(desc(gameRounds.endedAt))
    .limit(1);
  return row?.endedAt ?? null;
}
