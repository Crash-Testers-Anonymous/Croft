/**
 * Thin query helpers over packages/db. Keeps SQL out of the trigger/action
 * engine and executor so those stay readable.
 */

import {
  actionSteps,
  actions,
  activeViewers,
  chatMessages,
  counters,
  counterValues,
  type Database,
  events,
  integrations,
  loyaltyLedger,
  loyaltyPoints,
  plugins,
  quotes,
  redemptionLog,
  redemptionStoreItems,
  scheduledTriggers,
  songRequests,
  streamSessions,
  triggers,
  variables,
} from '@streamtool/db';
import { and, asc, desc, eq, ilike, inArray, isNull, lt, sql } from 'drizzle-orm';

export interface LoadedAction {
  id: number;
  name: string;
  trigger: typeof triggers.$inferSelect;
  steps: (typeof actionSteps.$inferSelect)[];
}

// --- Action cache ---
//
// Previously this reloaded every enabled action (plus one query per action
// for its steps — N+1) on EVERY inbound event. At 50 actions and 100
// events/sec that's ~5,100 queries/sec before any action does real work.
// Instead: load once, cache in memory, and invalidate explicitly from the
// HTTP write paths (see http.ts) — plus a Redis broadcast (see redis.ts's
// publishActionsChanged/subscribeToActionsChanged) so an edit made against
// one core replica's REST API invalidates every other replica's cache too.

let cachedActions: LoadedAction[] | null = null;

export function invalidateActionCache(): void {
  cachedActions = null;
}

/** All enabled actions with their trigger and ordered steps, for event-based matching. Cached — see above. */
export async function loadEnabledEventActions(db: Database): Promise<LoadedAction[]> {
  if (cachedActions) return cachedActions;

  const rows = await db
    .select()
    .from(actions)
    .innerJoin(triggers, eq(triggers.actionId, actions.id))
    .where(and(eq(actions.enabled, true), eq(triggers.triggerType, 'event')));

  const actionIds = rows.map((row) => row.actions.id);
  const stepsByAction = new Map<number, (typeof actionSteps.$inferSelect)[]>();
  if (actionIds.length > 0) {
    const steps = await db
      .select()
      .from(actionSteps)
      .where(inArray(actionSteps.actionId, actionIds))
      .orderBy(actionSteps.position);
    for (const step of steps) {
      const list = stepsByAction.get(step.actionId);
      if (list) list.push(step);
      else stepsByAction.set(step.actionId, [step]);
    }
  }

  cachedActions = rows.map((row) => ({
    id: row.actions.id,
    name: row.actions.name,
    trigger: row.triggers,
    steps: stepsByAction.get(row.actions.id) ?? [],
  }));
  return cachedActions;
}

export interface LoadedActionWithTrigger {
  id: number;
  name: string;
  enabled: boolean;
  description: string | null;
  trigger: typeof triggers.$inferSelect;
}

/**
 * All event-triggered actions with their trigger — enabled AND disabled, unlike
 * loadEnabledEventActions (which intentionally excludes disabled actions since it feeds the hot
 * event-matching path). Used by commands.ts's listCommands: a disabled command should still show
 * up on the Commands page/public listing, just marked disabled, rather than vanishing. Not
 * cached — read only from the Dashboard's Commands page and public-api's short-TTL-cached
 * /commands proxy, nowhere near the per-event hot path loadEnabledEventActions guards.
 */
export async function loadAllEventActionsWithTriggers(
  db: Database,
): Promise<LoadedActionWithTrigger[]> {
  const rows = await db
    .select()
    .from(actions)
    .innerJoin(triggers, eq(triggers.actionId, actions.id))
    .where(eq(triggers.triggerType, 'event'));

  return rows.map((row) => ({
    id: row.actions.id,
    name: row.actions.name,
    enabled: row.actions.enabled,
    description: row.actions.description,
    trigger: row.triggers,
  }));
}

/** Timer triggers due to run right now (interval elapsed or cron — interval only for MVP). */
export async function loadDueScheduledTriggers(db: Database) {
  const now = Date.now();
  const rows = await db
    .select()
    .from(scheduledTriggers)
    .innerJoin(actions, eq(actions.id, scheduledTriggers.actionId))
    .where(and(eq(scheduledTriggers.enabled, true), eq(actions.enabled, true)));

  return rows.filter((row) => {
    const { intervalMs, lastRunAt } = row.scheduled_triggers;
    if (!intervalMs) return false; // cron_expr not evaluated in MVP — interval only
    const last = lastRunAt ? new Date(lastRunAt).getTime() : 0;
    return now - last >= intervalMs;
  });
}

export async function markScheduledTriggerRan(db: Database, id: number): Promise<void> {
  await db
    .update(scheduledTriggers)
    .set({ lastRunAt: new Date() })
    .where(eq(scheduledTriggers.id, id));
}

export async function loadActionSteps(db: Database, actionId: number) {
  return db
    .select()
    .from(actionSteps)
    .where(eq(actionSteps.actionId, actionId))
    .orderBy(actionSteps.position);
}

// --- Variables (used by variable.get / variable.set action steps) ---

export async function getVariable(
  db: Database,
  scope: 'global' | 'user',
  key: string,
  userId?: string,
): Promise<unknown> {
  const [row] = await db
    .select()
    .from(variables)
    .where(
      and(
        eq(variables.scope, scope),
        eq(variables.key, key),
        userId ? eq(variables.userId, userId) : isNull(variables.userId),
      ),
    )
    // Newest first — belt-and-suspenders against any duplicate row a pre-fix setVariable already
    // wrote (see setVariable's comment above); with the fix, there should only ever be one match.
    .orderBy(desc(variables.updatedAt))
    .limit(1);
  return row?.value;
}

export async function setVariable(
  db: Database,
  scope: 'global' | 'user',
  key: string,
  value: unknown,
  userId?: string,
): Promise<void> {
  // Explicit update-then-insert, not `.onConflictDoUpdate` — Postgres unique indexes treat every
  // NULL as distinct from every other NULL, so a global-scope row (userId IS NULL) never conflicts
  // with itself on a second write; onConflictDoUpdate would silently insert a duplicate row every
  // time instead of updating (found live via !alerts toggling alerts_enabled back and forth).
  // Matches getVariable's own WHERE shape above, so what this writes is exactly what that reads.
  const matchClause = and(
    eq(variables.scope, scope),
    eq(variables.key, key),
    userId ? eq(variables.userId, userId) : isNull(variables.userId),
  );
  const [updated] = await db
    .update(variables)
    .set({ value, updatedAt: new Date() })
    .where(matchClause)
    .returning({ id: variables.id });
  if (updated) return;
  await db.insert(variables).values({ scope, key, userId, value, updatedAt: new Date() });
}

/** Listing is dashboard-only (browsing/editing all variables) — action steps only ever fetch by key. */
export function listVariables(db: Database) {
  return db.select().from(variables).orderBy(variables.scope, variables.key);
}

export async function deleteVariable(db: Database, id: number): Promise<void> {
  await db.delete(variables).where(eq(variables.id, id));
}

// --- Counters (deaths, wins, or anything else a streamer wants to track) ---

export function listCounters(db: Database) {
  return db.select().from(counters).orderBy(counters.name);
}

export async function getCounter(db: Database, id: number) {
  const [row] = await db.select().from(counters).where(eq(counters.id, id)).limit(1);
  return row ? row : null; // ternary, not `??` — see setVariable's identical comment above
}

export async function createCounter(db: Database, name: string, resetOnGameChange: boolean) {
  const [row] = await db.insert(counters).values({ name, resetOnGameChange }).returning();
  return row;
}

export async function deleteCounter(db: Database, id: number): Promise<void> {
  await db.delete(counters).where(eq(counters.id, id)); // counter_values cascades via its FK
}

/** 'global' for a counter that doesn't scope by game, or `game:<name>` for one that does — reads
 * the same 'current_game' variable index.ts's onInboundEvent keeps updated from Twitch's
 * channel.update EventSub events. Falls back to 'global' if resetOnGameChange is on but no game
 * is known yet (fresh install, or a platform with no category concept like YouTube/TikTok). */
async function counterScopeKey(
  db: Database,
  counter: { resetOnGameChange: boolean },
): Promise<string> {
  if (!counter.resetOnGameChange) return 'global';
  const game = await getVariable(db, 'global', 'current_game');
  return typeof game === 'string' && game ? `game:${game}` : 'global';
}

/** Reads the current value for a counter's active scope — does not create a row, so a
 * never-touched counter (or one that just switched to a game with no history yet) reads as 0
 * without writing anything. */
export async function getCounterValue(db: Database, counterId: number): Promise<number> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return 0;
  const scopeKey = await counterScopeKey(db, counter);
  const [row] = await db
    .select()
    .from(counterValues)
    .where(and(eq(counterValues.counterId, counterId), eq(counterValues.scopeKey, scopeKey)))
    .limit(1);
  return row?.value ?? 0;
}

/** Returns null if the counter doesn't exist, otherwise the new value. Safe to use
 * onConflictDoUpdate here (unlike variables.setVariable) — scopeKey is NOT NULL with a default,
 * so Postgres's unique index conflicts correctly on every write. */
export async function adjustCounter(
  db: Database,
  counterId: number,
  delta: number,
): Promise<{ name: string; value: number } | null> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return null;
  const scopeKey = await counterScopeKey(db, counter);
  const [row] = await db
    .insert(counterValues)
    .values({ counterId, scopeKey, value: delta })
    .onConflictDoUpdate({
      target: [counterValues.counterId, counterValues.scopeKey],
      set: { value: sql`${counterValues.value} + ${delta}`, updatedAt: new Date() },
    })
    .returning({ value: counterValues.value });
  return { name: counter.name, value: row.value };
}

export async function resetCounter(
  db: Database,
  counterId: number,
): Promise<{ name: string; value: number } | null> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return null;
  const scopeKey = await counterScopeKey(db, counter);
  await db
    .insert(counterValues)
    .values({ counterId, scopeKey, value: 0 })
    .onConflictDoUpdate({
      target: [counterValues.counterId, counterValues.scopeKey],
      set: { value: 0, updatedAt: new Date() },
    });
  return { name: counter.name, value: 0 };
}

// --- Loyalty points (platform-agnostic ledger) ---

export async function getLoyaltyBalance(
  db: Database,
  platform: string,
  userId: string,
): Promise<number> {
  const [row] = await db
    .select()
    .from(loyaltyPoints)
    .where(and(eq(loyaltyPoints.platform, platform), eq(loyaltyPoints.userId, userId)))
    .limit(1);
  return row?.balance ?? 0;
}

/**
 * Atomic upsert — the balance change happens in one statement
 * (`GREATEST(0, balance + delta)`) instead of a separate read then write, so
 * two concurrent awards for the same viewer (e.g. a cheer landing the same
 * moment as a watch-time tick) can't clobber one another.
 */
export async function adjustLoyaltyBalance(
  db: Database,
  platform: string,
  userId: string,
  username: string,
  delta: number,
  reason = 'adjust',
): Promise<number> {
  // Balance update and ledger insert must land together — a ledger write failure after a
  // committed balance change would leave the running total without a matching audit entry.
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(loyaltyPoints)
      .values({ platform, userId, username, balance: Math.max(0, delta), updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [loyaltyPoints.platform, loyaltyPoints.userId],
        set: {
          balance: sql`GREATEST(0, ${loyaltyPoints.balance} + ${delta})`,
          username,
          updatedAt: new Date(),
        },
      })
      .returning({ balance: loyaltyPoints.balance });
    if (delta !== 0) {
      await tx.insert(loyaltyLedger).values({ platform, userId, delta, reason });
    }
    return row.balance;
  });
}

export async function getLeaderboard(db: Database, limit = 10) {
  return db.select().from(loyaltyPoints).orderBy(sql`${loyaltyPoints.balance} desc`).limit(limit);
}

/** Case-insensitive lookup for the `points.give` chat command, which only has a typed username
 * to go on (not a userId) — returns null for someone with no loyalty_points row yet (they have to
 * have chatted/watched at least once to be a transfer target, same constraint most bots apply). */
export async function findLoyaltyAccountByUsername(
  db: Database,
  platform: string,
  username: string,
) {
  const [row] = await db
    .select()
    .from(loyaltyPoints)
    .where(and(eq(loyaltyPoints.platform, platform), ilike(loyaltyPoints.username, username)))
    .limit(1);
  // Ternary, not `row ?? null` — TS narrows destructured `row` to always-defined here (no
  // noUncheckedIndexedAccess), which silently collapses `row ?? null`'s inferred type down to
  // non-nullable and breaks every caller/mock relying on this returning `| null`.
  return row ? row : null;
}

/**
 * Moves points from one viewer to another atomically — both balance changes (and their ledger
 * entries) commit together, or neither does. Returns null if the sender doesn't have `amount`
 * available, without touching either balance.
 */
export async function transferLoyaltyPoints(
  db: Database,
  platform: string,
  from: { userId: string; username: string },
  to: { userId: string; username: string },
  amount: number,
): Promise<{ fromBalance: number; toBalance: number } | null> {
  return db.transaction(async (tx) => {
    const [senderRow] = await tx
      .select()
      .from(loyaltyPoints)
      .where(and(eq(loyaltyPoints.platform, platform), eq(loyaltyPoints.userId, from.userId)))
      .limit(1);
    if (!senderRow || senderRow.balance < amount) return null;

    const [sender] = await tx
      .update(loyaltyPoints)
      .set({ balance: sql`${loyaltyPoints.balance} - ${amount}`, updatedAt: new Date() })
      .where(and(eq(loyaltyPoints.platform, platform), eq(loyaltyPoints.userId, from.userId)))
      .returning({ balance: loyaltyPoints.balance });
    const [recipient] = await tx
      .insert(loyaltyPoints)
      .values({
        platform,
        userId: to.userId,
        username: to.username,
        balance: amount,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [loyaltyPoints.platform, loyaltyPoints.userId],
        set: { balance: sql`${loyaltyPoints.balance} + ${amount}`, updatedAt: new Date() },
      })
      .returning({ balance: loyaltyPoints.balance });

    await tx.insert(loyaltyLedger).values([
      { platform, userId: from.userId, delta: -amount, reason: 'gift-sent' },
      { platform, userId: to.userId, delta: amount, reason: 'gift-received' },
    ]);

    return { fromBalance: sender.balance, toBalance: recipient.balance };
  });
}

/** Recent earn/spend history for the viewer-facing /me/history endpoint (Phase 14). */
export async function getLoyaltyHistory(
  db: Database,
  platform: string,
  userId: string,
  limit = 25,
) {
  return db
    .select()
    .from(loyaltyLedger)
    .where(and(eq(loyaltyLedger.platform, platform), eq(loyaltyLedger.userId, userId)))
    .orderBy(desc(loyaltyLedger.createdAt))
    .limit(limit);
}

export async function listStoreItems(db: Database) {
  return db.select().from(redemptionStoreItems).where(eq(redemptionStoreItems.enabled, true));
}

/** For the `!redeem <item name>` chat command, which only has a typed name to go on — the
 * Rewards Store page (and everything else) addresses items by id. Case-insensitive exact match,
 * not a substring search: "Song Skip" shouldn't also match "Song Request" and redeem the wrong
 * (possibly costlier) item just because a viewer's typing was close. */
export async function findStoreItemByName(db: Database, name: string) {
  const [item] = await db
    .select()
    .from(redemptionStoreItems)
    .where(and(eq(redemptionStoreItems.enabled, true), ilike(redemptionStoreItems.name, name)))
    .limit(1);
  // Ternary, not `item ?? null` — see findLoyaltyAccountByUsername's identical comment above for
  // why `??` silently collapses the inferred return type to non-nullable here.
  return item ? item : null;
}

/**
 * Runs the whole redeem as one transaction. The balance deduction is a
 * conditional UPDATE (`WHERE balance >= cost`) rather than a separate
 * check-then-decrement — Postgres locks the row for the duration of that
 * UPDATE, so two concurrent redemptions against the same balance serialize:
 * the second one's WHERE clause is re-evaluated against the first's already-
 * committed (lower) balance, instead of both reading the same starting
 * balance and both succeeding. The ledger row is written in the same
 * transaction so a crash between the two can't leave one without the other.
 */
export async function redeemStoreItem(
  db: Database,
  itemId: number,
  platform: string,
  userId: string,
  username: string,
): Promise<{ ok: boolean; error?: string; item?: typeof redemptionStoreItems.$inferSelect }> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(redemptionStoreItems)
      .where(eq(redemptionStoreItems.id, itemId))
      .limit(1);
    if (!item?.enabled) return { ok: false, error: 'Item not found or disabled.' };

    // Ensures a balance row exists (0 balance) so the conditional UPDATE below has a row to match —
    // a viewer who has never earned points has no loyalty_points row yet.
    await tx
      .insert(loyaltyPoints)
      .values({ platform, userId, username, balance: 0, updatedAt: new Date() })
      .onConflictDoNothing({ target: [loyaltyPoints.platform, loyaltyPoints.userId] });

    const updated = await tx
      .update(loyaltyPoints)
      .set({ balance: sql`${loyaltyPoints.balance} - ${item.cost}`, updatedAt: new Date() })
      .where(
        and(
          eq(loyaltyPoints.platform, platform),
          eq(loyaltyPoints.userId, userId),
          sql`${loyaltyPoints.balance} >= ${item.cost}`,
        ),
      )
      .returning({ balance: loyaltyPoints.balance });

    if (updated.length === 0) return { ok: false, error: 'Insufficient points.' };

    await tx
      .insert(loyaltyLedger)
      .values({ platform, userId, delta: -item.cost, reason: 'redeem' });
    await tx.insert(redemptionLog).values({
      itemId,
      platform,
      userId,
      username,
      status: item.fulfillmentType === 'manual' ? 'pending' : 'fulfilled',
    });
    return { ok: true, item };
  });
}

// --- Song requests (Phase 14 public-api front door + chat-command path share this) ---

export async function listSongQueue(db: Database) {
  return db
    .select()
    .from(songRequests)
    .where(eq(songRequests.status, 'queued'))
    .orderBy(asc(songRequests.createdAt));
}

/** Same conditional-UPDATE pattern as redeemStoreItem — avoids a check-then-decrement race. */
export async function addSongRequest(
  db: Database,
  platform: string,
  userId: string,
  username: string,
  query: string,
  cost: number,
): Promise<{ ok: boolean; error?: string; position?: number }> {
  return db.transaction(async (tx) => {
    if (cost > 0) {
      await tx
        .insert(loyaltyPoints)
        .values({ platform, userId, username, balance: 0, updatedAt: new Date() })
        .onConflictDoNothing({ target: [loyaltyPoints.platform, loyaltyPoints.userId] });

      const updated = await tx
        .update(loyaltyPoints)
        .set({ balance: sql`${loyaltyPoints.balance} - ${cost}`, updatedAt: new Date() })
        .where(
          and(
            eq(loyaltyPoints.platform, platform),
            eq(loyaltyPoints.userId, userId),
            sql`${loyaltyPoints.balance} >= ${cost}`,
          ),
        )
        .returning({ balance: loyaltyPoints.balance });

      if (updated.length === 0) return { ok: false, error: 'Insufficient points.' };
      await tx
        .insert(loyaltyLedger)
        .values({ platform, userId, delta: -cost, reason: 'songrequest' });
    }
    await tx.insert(songRequests).values({ platform, userId, username, query });
    const queue = await tx
      .select()
      .from(songRequests)
      .where(eq(songRequests.status, 'queued'))
      .orderBy(asc(songRequests.createdAt));
    return { ok: true, position: queue.length };
  });
}

// --- Active viewers / watch-time (Phase 2 loyalty system) ---

export async function upsertActiveViewer(
  db: Database,
  platform: string,
  userId: string,
  username: string,
) {
  await db
    .insert(activeViewers)
    .values({ platform, userId, username, joinedAt: new Date(), lastSeenAt: new Date() })
    .onConflictDoUpdate({
      target: [activeViewers.platform, activeViewers.userId],
      set: { lastSeenAt: new Date(), username },
    });
}

export async function removeActiveViewer(db: Database, platform: string, userId: string) {
  await db
    .delete(activeViewers)
    .where(and(eq(activeViewers.platform, platform), eq(activeViewers.userId, userId)));
}

/**
 * Refreshes lastSeenAt for an already-known active viewer — deliberately UPDATE-only (no upsert)
 * so an event from someone we never saw a viewer.join for doesn't fabricate a presence row.
 * Exists because TikTok's WebCast protocol never emits viewer.leave (see
 * packages/tiktok/src/live-connector-adapter.ts) — a TikTok viewer who joins and later actually
 * leaves would otherwise sit in active_viewers earning watch-time points forever. Any other
 * presence signal from that viewer (chat, like, share, a paid event, ...) keeps their row fresh;
 * pruneStaleActiveViewers below removes anyone who's gone quiet.
 */
export async function touchActiveViewer(db: Database, platform: string, userId: string) {
  await db
    .update(activeViewers)
    .set({ lastSeenAt: new Date() })
    .where(and(eq(activeViewers.platform, platform), eq(activeViewers.userId, userId)));
}

/** Evicts active_viewers rows that have gone quiet longer than staleMs — see touchActiveViewer's
 * doc comment for why this matters specifically for platforms with no viewer.leave event. */
export async function pruneStaleActiveViewers(db: Database, staleMs: number): Promise<number> {
  const cutoff = new Date(Date.now() - staleMs);
  const result = await db.delete(activeViewers).where(lt(activeViewers.lastSeenAt, cutoff));
  return result.rowCount ?? 0;
}

export async function listActiveViewers(db: Database) {
  return db.select().from(activeViewers);
}

/**
 * Awards `pointsPerTick` to every currently active viewer in one statement
 * instead of one round-trip per viewer — the watch-time loop previously did
 * a sequential `adjustLoyaltyBalance` per row, which at 10k concurrent
 * viewers is 10k one-at-a-time round-trips every 60s.
 */
export async function accrueWatchTimePoints(db: Database, pointsPerTick: number): Promise<number> {
  // Literal table/column identifiers here are our own schema (static, not user input) — only
  // pointsPerTick is an interpolated runtime value, which drizzle's `sql` template parameterizes.
  const result = await db.execute(sql`
    INSERT INTO loyalty_points (platform, user_id, username, balance, updated_at)
    SELECT platform, user_id, username, ${pointsPerTick}, now()
    FROM active_viewers
    ON CONFLICT (platform, user_id) DO UPDATE
    SET balance = loyalty_points.balance + excluded.balance,
        username = excluded.username,
        updated_at = now()
  `);
  return result.rowCount ?? 0;
}

// --- Plugin registry listing (Phase 13 will own writes; core just reads for the Dashboard) ---

export async function listPlugins(db: Database) {
  return db.select().from(plugins);
}

// --- Chat/event logging settings (opt-in) ---
//
// Reuses the same `integrations` row (name = 'dashboard-settings') the Dashboard's Settings page
// already reads/writes for chatLoggingEnabled (see packages/dashboard/lib/settings-actions.ts) —
// there's no dedicated settings/config table in this schema, and `integrations` already exists
// specifically to hold a JSON config blob per named subsystem, so this piggybacks on that rather
// than inventing a new table. `variables` was the other candidate (see ENGINEERING_REVIEW's DB6
// note) but that table is a streamer-facing key/value store consumed by variable.get/set action
// steps — mixing operator-only settings into it would make both harder to reason about.
const SETTINGS_ROW_NAME = 'dashboard-settings';

// Unlike loadEnabledEventActions's cache (invalidated via a Redis broadcast on every write — see
// redis.ts), the Dashboard writes this row directly against Postgres via its own drizzle client
// (packages/dashboard/lib/settings-actions.ts), not through core's REST API — there is no write
// path here for core to hook an invalidation into. A short TTL is the simplest correct fix: still
// avoids a DB round trip on every single inbound event (the hottest path in the system), while
// bounding how stale a toggle flip can be to one refresh interval instead of "until this core
// process restarts."
const LOGGING_SETTINGS_TTL_MS = 10_000;
let cachedLoggingSettings: {
  chatLoggingEnabled: boolean;
  eventLoggingEnabled: boolean;
  retentionDays: number | undefined;
} | null = null;
let cachedLoggingSettingsAt = 0;

export async function getLoggingSettings(db: Database): Promise<{
  chatLoggingEnabled: boolean;
  eventLoggingEnabled: boolean;
  retentionDays: number | undefined;
}> {
  if (cachedLoggingSettings && Date.now() - cachedLoggingSettingsAt < LOGGING_SETTINGS_TTL_MS) {
    return cachedLoggingSettings;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  const retentionDays =
    typeof config.retentionDays === 'number' && config.retentionDays > 0
      ? config.retentionDays
      : undefined;
  cachedLoggingSettings = {
    chatLoggingEnabled: config.chatLoggingEnabled === true,
    eventLoggingEnabled: config.eventLoggingEnabled === true,
    retentionDays,
  };
  cachedLoggingSettingsAt = Date.now();
  return cachedLoggingSettings;
}

// Same TTL-cached, same settings row — separate cache slot so a currency-label read doesn't
// force-refresh (or get force-refreshed by) the logging-settings cache above; they're written
// independently on the Settings page and have no reason to share a staleness window.
let cachedCurrencyLabel: string | null = null;
let cachedCurrencyLabelAt = 0;

/** Display name for the points/currency system (default "points") — read by every points.*
 * chat command (points.balance/give/leaderboard) so a streamer can rename their currency once on
 * the Settings page instead of it being hardcoded everywhere the balance gets mentioned in chat. */
export async function getCurrencyLabel(db: Database): Promise<string> {
  if (
    cachedCurrencyLabel !== null &&
    Date.now() - cachedCurrencyLabelAt < LOGGING_SETTINGS_TTL_MS
  ) {
    return cachedCurrencyLabel;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  cachedCurrencyLabel =
    typeof config.currencyLabel === 'string' && config.currencyLabel.trim()
      ? config.currencyLabel.trim()
      : 'points';
  cachedCurrencyLabelAt = Date.now();
  return cachedCurrencyLabel;
}

// --- Quotes ---

export async function addQuote(
  db: Database,
  text: string,
  addedBy: string | null,
): Promise<{ id: number; text: string }> {
  const [row] = await db.insert(quotes).values({ text, addedBy }).returning();
  return { id: row.id, text: row.text };
}

export async function getQuoteById(
  db: Database,
  id: number,
): Promise<{ id: number; text: string } | null> {
  const [row] = await db.select().from(quotes).where(eq(quotes.id, id)).limit(1);
  return row ? { id: row.id, text: row.text } : null;
}

/** Postgres's `ORDER BY random()` — fine at the scale a single-streamer quote list ever reaches
 * (hundreds, not millions, of rows), and needs no separate count-then-pick round trip. */
export async function getRandomQuote(db: Database): Promise<{ id: number; text: string } | null> {
  const [row] = await db.select().from(quotes).orderBy(sql`random()`).limit(1);
  return row ? { id: row.id, text: row.text } : null;
}

export async function deleteQuote(db: Database, id: number): Promise<boolean> {
  const result = await db.delete(quotes).where(eq(quotes.id, id));
  return (result.rowCount ?? 0) > 0;
}

// --- Chat log writer (opt-in — see getLoggingSettings) ---

export async function insertChatMessage(
  db: Database,
  row: {
    platform: string;
    sessionId: number | null;
    userId: string;
    username: string;
    displayName: string | null;
    content: string;
  },
): Promise<void> {
  await db.insert(chatMessages).values(row);
}

// --- Event log writer (opt-in — see getLoggingSettings) ---

export async function insertEventLog(
  db: Database,
  row: {
    platform: string;
    type: string;
    sourceUserId: string | null;
    sourceUsername: string | null;
    data: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(events).values(row);
}

// --- Stream sessions (referenced by chatMessages.sessionId; drives the Analytics recap page) ---
//
// One open (endedAt IS NULL) session per platform at a time. stream.online opens a new one;
// stream.offline closes whichever is currently open for that platform. A stray/duplicate
// stream.online while one is already open for that platform is treated as a no-op rather than
// opening a second concurrent session — connectors can and do re-fire this on reconnect (see
// youtube's poller and twitch's EventSub resubscribe path).

export async function getOpenSessionId(db: Database, platform: string): Promise<number | null> {
  const [row] = await db
    .select({ id: streamSessions.id })
    .from(streamSessions)
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)))
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  return row?.id ?? null;
}

/** For the !uptime chat command — when this platform has no open session, returns null (streamer
 * is offline there, or session tracking just hasn't caught up yet). */
export async function getOpenSessionStartedAt(
  db: Database,
  platform: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ startedAt: streamSessions.startedAt })
    .from(streamSessions)
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)))
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  return row?.startedAt ?? null;
}

/** Returns the (possibly newly created) open session id for this platform. */
export async function startStreamSession(db: Database, platform: string): Promise<number> {
  const existing = await getOpenSessionId(db, platform);
  if (existing !== null) return existing;
  const [row] = await db
    .insert(streamSessions)
    .values({ platform })
    .returning({ id: streamSessions.id });
  return row.id;
}

export async function endStreamSession(db: Database, platform: string): Promise<void> {
  await db
    .update(streamSessions)
    .set({ endedAt: new Date() })
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)));
}

export async function bumpSessionPeakViewers(
  db: Database,
  platform: string,
  viewerCount: number,
): Promise<void> {
  await db
    .update(streamSessions)
    .set({ peakViewers: sql`GREATEST(${streamSessions.peakViewers}, ${viewerCount})` })
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)));
}

// --- Retention pruning (chat_messages / events) ---
//
// Deletes rows older than retentionDays — see scheduler.ts's startRetentionPruneLoop for the
// setInterval wiring. Returns counts for logging/testing.

export async function pruneOldLogs(
  db: Database,
  retentionDays: number,
): Promise<{ chatMessagesDeleted: number; eventsDeleted: number }> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const deletedChat = await db.delete(chatMessages).where(lt(chatMessages.timestamp, cutoff));
  const deletedEvents = await db.delete(events).where(lt(events.createdAt, cutoff));
  return {
    chatMessagesDeleted: deletedChat.rowCount ?? 0,
    eventsDeleted: deletedEvents.rowCount ?? 0,
  };
}
