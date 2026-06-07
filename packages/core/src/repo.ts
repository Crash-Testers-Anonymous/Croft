/**
 * Thin query helpers over packages/db. Keeps SQL out of the trigger/action
 * engine and executor so those stay readable.
 */

import {
  actionSteps,
  actions,
  activeViewers,
  type Database,
  loyaltyLedger,
  loyaltyPoints,
  plugins,
  redemptionLog,
  redemptionStoreItems,
  scheduledTriggers,
  songRequests,
  triggers,
  variables,
} from '@streamtool/db';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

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
  await db
    .insert(variables)
    .values({ scope, key, userId, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [variables.scope, variables.key, variables.userId],
      set: { value, updatedAt: new Date() },
    });
}

/** Listing is dashboard-only (browsing/editing all variables) — action steps only ever fetch by key. */
export function listVariables(db: Database) {
  return db.select().from(variables).orderBy(variables.scope, variables.key);
}

export async function deleteVariable(db: Database, id: number): Promise<void> {
  await db.delete(variables).where(eq(variables.id, id));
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
