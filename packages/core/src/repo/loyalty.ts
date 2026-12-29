/**
 * Loyalty points (platform-agnostic ledger), the redemption store, and song requests. Split out
 * of what used to be one 924-line repo.ts — see this directory's own index.ts (repo.ts) for the
 * split rationale. Store items/redemption and song requests both share the same conditional-
 * UPDATE balance-deduction pattern as the plain points functions, which is why they live
 * together here rather than in their own files.
 */
import {
  type Database,
  loyaltyLedger,
  loyaltyPoints,
  redemptionLog,
  redemptionStoreItems,
  songRequests,
} from '@streamtool/db';
import { recordLoyaltyPointsDelta, recordRedemption, recordSongRequest } from '@streamtool/shared';
import { and, asc, desc, eq, ilike, sql } from 'drizzle-orm';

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
    // A subtraction stops at zero, and the ledger records what was really taken: viewer ranks add
    // charges back on, so a logged but never-taken amount would raise them.
    let applied = delta;
    if (delta < 0) {
      const [current] = await tx
        .select({ balance: loyaltyPoints.balance })
        .from(loyaltyPoints)
        .where(and(eq(loyaltyPoints.platform, platform), eq(loyaltyPoints.userId, userId)))
        .for('update');
      applied = -Math.min(-delta, current?.balance ?? 0);
    }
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
    if (applied !== 0) {
      await tx.insert(loyaltyLedger).values({ platform, userId, delta: applied, reason });
      recordLoyaltyPointsDelta(platform, reason, applied);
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
    // Conditional UPDATE (`WHERE balance >= amount`), not a separate SELECT-then-UPDATE — same
    // pattern as redeemStoreItem/addSongRequest below. Postgres locks the sender's row for the
    // duration of this UPDATE, so two concurrent transfers against the same balance serialize:
    // the second one's WHERE clause re-evaluates against the first's already-committed (lower)
    // balance instead of both reading the same starting balance and both succeeding (a
    // double-spend). A prior version of this function used a plain SELECT check followed by an
    // unconditional UPDATE, which had exactly that race — see the C1 regression test in
    // packages/core/test/loyalty.integration.test.ts for a concurrent-transfer reproduction.
    const [sender] = await tx
      .update(loyaltyPoints)
      .set({ balance: sql`${loyaltyPoints.balance} - ${amount}`, updatedAt: new Date() })
      .where(
        and(
          eq(loyaltyPoints.platform, platform),
          eq(loyaltyPoints.userId, from.userId),
          sql`${loyaltyPoints.balance} >= ${amount}`,
        ),
      )
      .returning({ balance: loyaltyPoints.balance });
    if (!sender) return null;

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
    recordLoyaltyPointsDelta(platform, 'gift-sent', -amount);
    recordLoyaltyPointsDelta(platform, 'gift-received', amount);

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
    recordLoyaltyPointsDelta(platform, 'redeem', -item.cost);
    await tx.insert(redemptionLog).values({
      itemId,
      platform,
      userId,
      username,
      status: item.fulfillmentType === 'manual' ? 'pending' : 'fulfilled',
      cost: item.cost,
    });
    recordRedemption(item.name);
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
): Promise<{ ok: boolean; error?: string; position?: number; id?: number }> {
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
      recordLoyaltyPointsDelta(platform, 'songrequest', -cost);
    }
    const [request] = await tx
      .insert(songRequests)
      .values({ platform, userId, username, query, cost })
      .returning({ id: songRequests.id });
    recordSongRequest(platform);
    const queue = await tx
      .select()
      .from(songRequests)
      .where(eq(songRequests.status, 'queued'))
      .orderBy(asc(songRequests.createdAt));
    return { ok: true, position: queue.length, id: request.id };
  });
}

/**
 * Takes `cost` points if, and only if, the viewer has them: one conditional UPDATE plus the ledger
 * row, like redeemStoreItem. Returns false without touching anything otherwise. Pass a transaction
 * as `db` to make the spend part of a larger change.
 */
export async function spendLoyaltyPoints(
  db: Database,
  platform: string,
  userId: string,
  cost: number,
  reason: string,
): Promise<boolean> {
  if (cost <= 0) return true;
  return db.transaction(async (tx) => {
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
    if (updated.length === 0) return false;
    await tx.insert(loyaltyLedger).values({ platform, userId, delta: -cost, reason });
    recordLoyaltyPointsDelta(platform, reason, -cost);
    return true;
  });
}
