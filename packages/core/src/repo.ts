/**
 * Thin query helpers over packages/db. Keeps SQL out of the trigger/action
 * engine and executor so those stay readable.
 */

import {
  actionSteps,
  actions,
  activeViewers,
  type Database,
  loyaltyPoints,
  plugins,
  redemptionLog,
  redemptionStoreItems,
  scheduledTriggers,
  triggers,
  variables,
} from '@streamtool/db';
import { and, eq, isNull, sql } from 'drizzle-orm';

export interface LoadedAction {
  id: number;
  name: string;
  trigger: typeof triggers.$inferSelect;
  steps: (typeof actionSteps.$inferSelect)[];
}

/** All enabled actions with their trigger and ordered steps, for event-based matching. */
export async function loadEnabledEventActions(db: Database): Promise<LoadedAction[]> {
  const rows = await db
    .select()
    .from(actions)
    .innerJoin(triggers, eq(triggers.actionId, actions.id))
    .where(and(eq(actions.enabled, true), eq(triggers.triggerType, 'event')));

  const result: LoadedAction[] = [];
  for (const row of rows) {
    const steps = await db
      .select()
      .from(actionSteps)
      .where(eq(actionSteps.actionId, row.actions.id))
      .orderBy(actionSteps.position);
    result.push({ id: row.actions.id, name: row.actions.name, trigger: row.triggers, steps });
  }
  return result;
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

// --- Cooldowns (backed by variables table: scope='global'|'user', key=`cooldown:<triggerId>`) ---

export async function isOnCooldown(
  db: Database,
  triggerId: number,
  scope: 'global' | 'per-user',
  userId: string | undefined,
  cooldownMs: number,
): Promise<boolean> {
  if (cooldownMs <= 0) return false;
  const key = `cooldown:${triggerId}`;
  const effectiveUserId = scope === 'per-user' ? userId : undefined;
  const [row] = await db
    .select()
    .from(variables)
    .where(
      and(
        eq(variables.scope, scope === 'per-user' ? 'user' : 'global'),
        eq(variables.key, key),
        effectiveUserId ? eq(variables.userId, effectiveUserId) : isNull(variables.userId),
      ),
    )
    .limit(1);
  if (!row?.updatedAt) return false;
  return Date.now() - new Date(row.updatedAt).getTime() < cooldownMs;
}

export async function markCooldown(
  db: Database,
  triggerId: number,
  scope: 'global' | 'per-user',
  userId: string | undefined,
): Promise<void> {
  const key = `cooldown:${triggerId}`;
  const dbScope = scope === 'per-user' ? 'user' : 'global';
  const effectiveUserId = scope === 'per-user' ? userId : undefined;
  await db
    .insert(variables)
    .values({
      scope: dbScope,
      key,
      userId: effectiveUserId,
      value: { at: Date.now() },
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [variables.scope, variables.key, variables.userId],
      set: { value: { at: Date.now() }, updatedAt: new Date() },
    });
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

export async function adjustLoyaltyBalance(
  db: Database,
  platform: string,
  userId: string,
  username: string,
  delta: number,
): Promise<number> {
  const existing = await getLoyaltyBalance(db, platform, userId);
  const balance = Math.max(0, existing + delta);
  await db
    .insert(loyaltyPoints)
    .values({ platform, userId, username, balance, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [loyaltyPoints.platform, loyaltyPoints.userId],
      set: { balance, username, updatedAt: new Date() },
    });
  return balance;
}

export async function getLeaderboard(db: Database, limit = 10) {
  return db.select().from(loyaltyPoints).orderBy(sql`${loyaltyPoints.balance} desc`).limit(limit);
}

export async function redeemStoreItem(
  db: Database,
  itemId: number,
  platform: string,
  userId: string,
  username: string,
): Promise<{ ok: boolean; error?: string; item?: typeof redemptionStoreItems.$inferSelect }> {
  const [item] = await db
    .select()
    .from(redemptionStoreItems)
    .where(eq(redemptionStoreItems.id, itemId))
    .limit(1);
  if (!item?.enabled) return { ok: false, error: 'Item not found or disabled.' };

  const balance = await getLoyaltyBalance(db, platform, userId);
  if (balance < item.cost) return { ok: false, error: 'Insufficient points.' };

  await adjustLoyaltyBalance(db, platform, userId, username, -item.cost);
  await db.insert(redemptionLog).values({
    itemId,
    platform,
    userId,
    username,
    status: item.fulfillmentType === 'manual' ? 'pending' : 'fulfilled',
  });
  return { ok: true, item };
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

// --- Plugin registry listing (Phase 13 will own writes; core just reads for the Dashboard) ---

export async function listPlugins(db: Database) {
  return db.select().from(plugins);
}
