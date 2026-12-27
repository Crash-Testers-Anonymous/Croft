/**
 * Database side of game effects. The two places where points move are addRequest (taken, together
 * with the request row) and giveBackPoints (returned, together with the status change); both are one
 * transaction, so a crash leaves either both or neither.
 */
import {
  type Database,
  gameEffectBlocks,
  gameEffectGames,
  gameEffectRequests,
  gameEffectSettings,
  gameEffects,
  type guestChannels,
  streamSessions,
  tipCupConfig,
} from '@streamtool/db';
import type { EffectDefinition, PackEffect, UserLevel } from '@streamtool/shared';
import { findGamePack } from '@streamtool/shared';
import { and, asc, desc, eq, gt, gte, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { adjustLoyaltyBalance, spendLoyaltyPoints } from '../repo/loyalty.js';
import { getLiveSession } from '../stream-session.js';
import { type Effect, type PayMethod, requestProblem, type Settings } from './rules.js';

export type Game = typeof gameEffectGames.$inferSelect;
export type EffectRequest = typeof gameEffectRequests.$inferSelect;
export type Guest = typeof guestChannels.$inferSelect;

/** Serialises "count, check, insert" in addRequest. See JOIN_QUEUE_LOCK_KEY in repo/queue.ts for
 * why this is a blocking lock. */
const ADD_REQUEST_LOCK_KEY = 727_100_05;
const SETTINGS_ID = 1;
const LOST = ['failed', 'refunded'];
/** Without an open stream session (testing offline) "this stream" means the last 12 hours. */
const OFFLINE_WINDOW_MS = 12 * 60 * 60_000;

export async function getSettings(db: Database): Promise<Settings> {
  const [row] = await db
    .select()
    .from(gameEffectSettings)
    .where(eq(gameEffectSettings.id, SETTINGS_ID));
  if (row) return row;
  await db.insert(gameEffectSettings).values({ id: SETTINGS_ID }).onConflictDoNothing();
  const [created] = await db
    .select()
    .from(gameEffectSettings)
    .where(eq(gameEffectSettings.id, SETTINGS_ID));
  return created;
}

export async function updateSettings(
  db: Database,
  patch: Partial<Omit<Settings, 'id' | 'updatedAt'>>,
): Promise<Settings> {
  await getSettings(db);
  const [row] = await db
    .update(gameEffectSettings)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(gameEffectSettings.id, SETTINGS_ID))
    .returning();
  return row;
}

/** Start of the running stream on any platform, or null when offline. */
export async function liveSince(db: Database): Promise<Date | null> {
  return (await getLiveSession(db))?.startedAt ?? null;
}

export async function lastStreamEnd(db: Database): Promise<Date | null> {
  const [row] = await db
    .select({ endedAt: streamSessions.endedAt })
    .from(streamSessions)
    .where(sql`${streamSessions.endedAt} is not null`)
    .orderBy(desc(streamSessions.endedAt))
    .limit(1);
  return row?.endedAt ?? null;
}

export async function getTipRates(db: Database): Promise<Record<string, number>> {
  const [row] = await db
    .select({ rates: tipCupConfig.conversionRates })
    .from(tipCupConfig)
    .limit(1);
  return row?.rates ?? {};
}

// --- Games and effects ---

export async function listGames(db: Database): Promise<Game[]> {
  return db.select().from(gameEffectGames).orderBy(asc(gameEffectGames.id));
}

export async function getGame(db: Database, id: number): Promise<Game | null> {
  const [row] = await db.select().from(gameEffectGames).where(eq(gameEffectGames.id, id));
  return row ? row : null;
}

function packEffectRow(gameId: number, e: PackEffect): typeof gameEffects.$inferInsert {
  return {
    gameId,
    key: e.key,
    name: e.name,
    description: e.description,
    kind: e.kind,
    pricePoints: e.pricePoints,
    cooldownSeconds: e.cooldownSeconds,
    durationSeconds: e.durationSeconds,
  };
}

/** Adds a game with every effect of its pack. The first game becomes the active one. */
export async function addGame(
  db: Database,
  input: {
    packId: string;
    name?: string;
    connectorRef?: string | null;
    playerName?: string | null;
  },
): Promise<Game> {
  const pack = findGamePack(input.packId);
  if (!pack) throw new Error(`unknown game pack "${input.packId}"`);
  return db.transaction(async (tx) => {
    const [game] = await tx
      .insert(gameEffectGames)
      .values({
        packId: pack.id,
        name: input.name || pack.name,
        connector: pack.connector,
        connectorRef: input.connectorRef ?? null,
        playerName: input.playerName ?? null,
      })
      .returning();
    if (pack.effects.length > 0) {
      await tx.insert(gameEffects).values(pack.effects.map((e) => packEffectRow(game.id, e)));
    }
    const settings = await getSettings(tx as unknown as Database);
    if (settings.activeGameId === null) {
      await updateSettings(tx as unknown as Database, { activeGameId: game.id });
    }
    return game;
  });
}

export async function updateGame(
  db: Database,
  id: number,
  patch: Partial<Pick<Game, 'name' | 'connectorRef' | 'playerName' | 'linkTokenHash'>>,
): Promise<Game | null> {
  const [row] = await db
    .update(gameEffectGames)
    .set(patch)
    .where(eq(gameEffectGames.id, id))
    .returning();
  return row ? row : null;
}

export async function deleteGame(db: Database, id: number): Promise<void> {
  await db.delete(gameEffectGames).where(eq(gameEffectGames.id, id));
  await db
    .update(gameEffectSettings)
    .set({ activeGameId: null })
    .where(eq(gameEffectSettings.activeGameId, id));
}

export async function listEffects(db: Database, gameId: number): Promise<Effect[]> {
  return db
    .select()
    .from(gameEffects)
    .where(eq(gameEffects.gameId, gameId))
    .orderBy(asc(gameEffects.id));
}

export async function getEffect(db: Database, id: number): Promise<Effect | null> {
  const [row] = await db.select().from(gameEffects).where(eq(gameEffects.id, id));
  return row ? row : null;
}

export async function insertEffect(
  db: Database,
  values: typeof gameEffects.$inferInsert,
): Promise<Effect | null> {
  const [row] = await db.insert(gameEffects).values(values).onConflictDoNothing().returning();
  return row ? row : null;
}

export async function updateEffect(
  db: Database,
  id: number,
  patch: Partial<Omit<Effect, 'id' | 'gameId' | 'key'>>,
): Promise<Effect | null> {
  const [row] = await db.update(gameEffects).set(patch).where(eq(gameEffects.id, id)).returning();
  return row ? row : null;
}

export async function deleteEffect(db: Database, id: number): Promise<void> {
  await db.delete(gameEffects).where(eq(gameEffects.id, id));
}

/** The effect's own definition, or the pack's. Null when the pack no longer has it. */
export function definitionOf(effect: Effect, game: Game): EffectDefinition | null {
  if (effect.definition) return effect.definition as EffectDefinition;
  const found = findGamePack(game.packId)?.effects.find((e) => e.key === effect.key);
  return found ? found.definition : null;
}

// --- Requests ---

/** Still wants something: waiting, on in the game, or money to give back. */
const isOpen = or(
  inArray(gameEffectRequests.status, ['queued', 'running']),
  inArray(gameEffectRequests.undoState, ['stored', 'due']),
  inArray(gameEffectRequests.refundState, ['pending', 'sent']),
);

export async function listOpen(db: Database): Promise<EffectRequest[]> {
  return db.select().from(gameEffectRequests).where(isOpen).orderBy(asc(gameEffectRequests.id));
}

export async function countOpen(
  db: Database,
  where: { gameId?: number; effectId?: number; guestId?: number },
): Promise<number> {
  const conditions = [isOpen];
  if (where.gameId) conditions.push(eq(gameEffectRequests.gameId, where.gameId));
  if (where.effectId) conditions.push(eq(gameEffectRequests.effectId, where.effectId));
  if (where.guestId) conditions.push(eq(gameEffectRequests.guestId, where.guestId));
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(gameEffectRequests)
    .where(and(...conditions));
  return row.n;
}

export async function listRecent(db: Database, limit: number): Promise<EffectRequest[]> {
  return db.select().from(gameEffectRequests).orderBy(desc(gameEffectRequests.id)).limit(limit);
}

export async function listStartedSince(db: Database, since: Date): Promise<EffectRequest[]> {
  return db
    .select()
    .from(gameEffectRequests)
    .where(gt(gameEffectRequests.startedAt, since))
    .orderBy(asc(gameEffectRequests.startedAt));
}

/** Conditional update: only while the row still looks like `expect`. Null = somebody was faster. */
export async function patchRequest(
  db: Database,
  id: number,
  patch: Partial<Omit<EffectRequest, 'id'>>,
  expect: Partial<Pick<EffectRequest, 'status' | 'refundState' | 'undoState'>> & {
    opId?: string | null;
  } = {},
): Promise<EffectRequest | null> {
  const conditions = [eq(gameEffectRequests.id, id)];
  if (expect.status) conditions.push(eq(gameEffectRequests.status, expect.status));
  if (expect.refundState) conditions.push(eq(gameEffectRequests.refundState, expect.refundState));
  if (expect.undoState) conditions.push(eq(gameEffectRequests.undoState, expect.undoState));
  if (expect.opId === null) conditions.push(isNull(gameEffectRequests.opId));
  else if (expect.opId) conditions.push(eq(gameEffectRequests.opId, expect.opId));
  const [row] = await db
    .update(gameEffectRequests)
    .set(patch)
    .where(and(...conditions))
    .returning();
  return row ? row : null;
}

/** When the effect was last asked for with success; its cooldown counts from there. */
export async function lastUse(db: Database, effectId: number): Promise<Date | null> {
  const [row] = await db
    .select({
      at: sql<Date | null>`max(coalesce(${gameEffectRequests.startedAt}, ${gameEffectRequests.createdAt}))`.mapWith(
        gameEffectRequests.createdAt,
      ),
    })
    .from(gameEffectRequests)
    .where(
      and(
        eq(gameEffectRequests.effectId, effectId),
        notInArray(gameEffectRequests.status, LOST),
        ne(gameEffectRequests.method, 'test'),
      ),
    );
  return row?.at ?? null;
}

/** Like lastUse, but only effects that really started; for requests that wait in the queue. */
export async function lastStart(db: Database, effectId: number): Promise<Date | null> {
  const [row] = await db
    .select({ at: gameEffectRequests.startedAt })
    .from(gameEffectRequests)
    .where(
      and(
        eq(gameEffectRequests.effectId, effectId),
        sql`${gameEffectRequests.startedAt} is not null`,
        notInArray(gameEffectRequests.status, LOST),
      ),
    )
    .orderBy(desc(gameEffectRequests.startedAt))
    .limit(1);
  return row?.at ?? null;
}

export function secondsLeft(since: Date | null, seconds: number, now: Date): number {
  if (!since) return 0;
  return Math.max(0, Math.ceil((since.getTime() + seconds * 1000 - now.getTime()) / 1000));
}

/** How often a viewer got an effect in this stream, asked for or as a surprise. What was given back
 * does not count. */
export async function viewerUses(
  db: Database,
  effectId: number,
  viewer: { platform: string; userId: string },
  now = new Date(),
): Promise<number> {
  const since = (await liveSince(db)) ?? new Date(now.getTime() - OFFLINE_WINDOW_MS);
  const [mine] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(gameEffectRequests)
    .where(
      and(
        or(
          eq(gameEffectRequests.effectId, effectId),
          sql`(${gameEffectRequests.plan}->>'effectId')::int = ${effectId}`,
        ),
        eq(gameEffectRequests.platform, viewer.platform),
        eq(gameEffectRequests.userId, viewer.userId),
        gte(gameEffectRequests.createdAt, since),
        notInArray(gameEffectRequests.status, LOST),
      ),
    );
  return mine.n;
}

export interface NewRequest {
  effect: Effect;
  method: PayMethod;
  paymentRef: string;
  paidAmount: number;
  platform: string;
  userId: string;
  username: string;
  shownName: string;
  level: UserLevel;
  guestId?: number | null;
  replyTo?: Record<string, unknown>;
  params: Record<string, string | number>;
  groupKey: string;
  redemption?: { rewardId: string; redemptionId: string };
  /** Something that is already wrong with a request that is already paid. */
  problem?: string | null;
}

export type AddResult =
  | { kind: 'queued'; request: EffectRequest }
  /** Already paid, but it cannot run: stored as failed, so the refund loop gives it back. */
  | { kind: 'returned'; request: EffectRequest; reason: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'duplicate' };

const PREPAID: PayMethod[] = ['channel_points', 'bits', 'tip', 'gift', 'sub', 'gift_sub'];

export async function addRequest(
  db: Database,
  r: NewRequest,
  currency: string,
  now = new Date(),
): Promise<AddResult> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ADD_REQUEST_LOCK_KEY})`);
    const [seen] = await tx
      .select({ id: gameEffectRequests.id })
      .from(gameEffectRequests)
      .where(eq(gameEffectRequests.paymentRef, r.paymentRef));
    if (seen) return { kind: 'duplicate' };

    const settings = await getSettings(tx);
    const since = await liveSince(tx);
    const [waiting] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(gameEffectRequests)
      .where(inArray(gameEffectRequests.status, ['queued', 'running']));
    const problem =
      r.problem ??
      requestProblem({
        settings,
        effect: r.effect,
        method: r.method,
        live: since !== null,
        level: r.level,
        blocked: await isBlocked(tx, r.platform, r.userId, now),
        fromGuest: !!r.guestId,
        open: waiting.n,
        viewerCount: await viewerUses(tx, r.effect.id, r, now),
        cooldownLeft: secondsLeft(await lastUse(tx, r.effect.id), r.effect.cooldownSeconds, now),
      });
    const prepaid = PREPAID.includes(r.method);
    if (problem && !prepaid) return { kind: 'refused', reason: problem };

    if (r.method === 'points' && r.paidAmount > 0) {
      const left = await spendLoyaltyPoints(tx, r.platform, r.userId, r.paidAmount, 'effect');
      if (left === null) {
        return { kind: 'refused', reason: `${r.effect.name} costs ${r.paidAmount} ${currency}` };
      }
    }
    const [request] = await tx
      .insert(gameEffectRequests)
      .values({
        effectId: r.effect.id,
        gameId: r.effect.gameId,
        effectName: r.effect.name,
        kind: r.effect.kind,
        status: problem ? 'failed' : 'queued',
        method: r.method,
        paymentRef: r.paymentRef,
        paidAmount: r.paidAmount,
        platform: r.platform,
        userId: r.userId,
        username: r.username,
        shownName: r.shownName,
        guestId: r.guestId ?? null,
        replyTo: { ...r.replyTo, ...r.redemption },
        params: r.params,
        // For a surprise: what it may pick depends on who asked.
        plan: { level: r.level },
        durationSeconds: r.effect.durationSeconds,
        groupKey: r.groupKey,
        error: problem ?? null,
        refundState: problem ? 'pending' : 'none',
        createdAt: now,
        paidAt: now,
        queuedAt: problem ? null : now,
        finishedAt: problem ? now : null,
      })
      .returning();
    return problem ? { kind: 'returned', request, reason: problem } : { kind: 'queued', request };
  });
}

/** Ends a refund: `failed` becomes `refunded` and the points are credited, or neither happens. A
 * second call finds nothing to change and credits nothing. Returns the row when it did it. */
export async function giveBackPoints(
  db: Database,
  request: EffectRequest,
  kind: 'points' | 'points_instead' | 'channel_points',
  points: number,
  account: { platform: string; userId: string; username: string },
): Promise<EffectRequest | null> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    const [row] = await tx
      .update(gameEffectRequests)
      .set({
        status: 'refunded',
        refundState: 'done',
        refundKind: kind,
        refundPoints: points,
        refundedAt: new Date(),
      })
      .where(
        and(
          eq(gameEffectRequests.id, request.id),
          eq(gameEffectRequests.status, 'failed'),
          inArray(gameEffectRequests.refundState, ['pending', 'sent']),
        ),
      )
      .returning();
    if (!row) return null;
    if (points > 0) {
      await adjustLoyaltyBalance(
        tx,
        account.platform,
        account.userId,
        account.username,
        points,
        kind === 'points' ? 'effect-refund' : 'effect-instead',
      );
    }
    return row;
  });
}

// --- Blocks ---

export async function isBlocked(
  db: Database,
  platform: string,
  userId: string,
  now = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select({ until: gameEffectBlocks.until })
    .from(gameEffectBlocks)
    .where(and(eq(gameEffectBlocks.platform, platform), eq(gameEffectBlocks.userId, userId)));
  return !!row && (row.until === null || row.until > now);
}

export async function blockViewer(
  db: Database,
  platform: string,
  userId: string,
  username: string,
  until: Date | null,
): Promise<void> {
  await db
    .insert(gameEffectBlocks)
    .values({ platform, userId, username, until })
    .onConflictDoUpdate({
      target: [gameEffectBlocks.platform, gameEffectBlocks.userId],
      set: { username, until, createdAt: new Date() },
    });
}

/** The platform lifted the ban or timeout. */
export async function unblockViewer(db: Database, platform: string, userId: string): Promise<void> {
  await db
    .delete(gameEffectBlocks)
    .where(and(eq(gameEffectBlocks.platform, platform), eq(gameEffectBlocks.userId, userId)));
}

export async function listBlocks(db: Database) {
  return db
    .select()
    .from(gameEffectBlocks)
    .where(or(isNull(gameEffectBlocks.until), gt(gameEffectBlocks.until, new Date())))
    .orderBy(desc(gameEffectBlocks.id))
    .limit(100);
}

export async function unblock(db: Database, id: number): Promise<void> {
  await db.delete(gameEffectBlocks).where(eq(gameEffectBlocks.id, id));
}

// --- Totals per chat ---

export interface ChatTotals {
  guestId: number | null;
  effects: number;
  points: number;
  bits: number;
  tips: number;
  channelPoints: number;
  subs: number;
}

/** What each chat did since `since`. Requests that were given back do not count. */
export async function chatTotals(db: Database, since: Date): Promise<ChatTotals[]> {
  const sum = (...methods: PayMethod[]) =>
    sql<number>`coalesce(sum(${gameEffectRequests.paidAmount}) filter (where ${inArray(
      gameEffectRequests.method,
      methods,
    )}), 0)::float`;
  return db
    .select({
      guestId: gameEffectRequests.guestId,
      effects: sql<number>`count(*)::int`,
      points: sum('points'),
      bits: sum('bits'),
      tips: sum('tip'),
      channelPoints: sum('channel_points'),
      subs: sum('sub', 'gift_sub'),
    })
    .from(gameEffectRequests)
    .where(
      and(
        gte(gameEffectRequests.createdAt, since),
        notInArray(gameEffectRequests.status, LOST),
        sql`${gameEffectRequests.method} <> 'test'`,
      ),
    )
    .groupBy(gameEffectRequests.guestId);
}
