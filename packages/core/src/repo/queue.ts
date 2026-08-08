/**
 * Game queue ("who's up next to play", Tier 3 D4) persistence and queries. Separate repo module
 * from raffles.ts — a queue is FIFO with removal (persistent across sessions, capped, viewer
 * self-service position lookup), not a draw-once entrant list, so the plumbing only rhymes with
 * raffles/polls rather than sharing code with them.
 */
import { type Database, gameQueueConfig, gameQueueEntries } from '@streamtool/db';
import { and, asc, eq, ilike, sql } from 'drizzle-orm';

const CONFIG_ROW_ID = 1;

/** Arbitrary bigint key namespacing joinQueue's advisory lock in Postgres's advisory-lock
 * keyspace — distinct from scheduler.ts's SCHEDULED_TRIGGER_LOCK_KEY/WATCH_TIME_LOCK_KEY/
 * RETENTION_PRUNE_LOCK_KEY (727_100_01-03), which serve a different purpose (single-instance
 * background loops) and use pg_try_advisory_xact_lock (non-blocking skip). This one uses the
 * BLOCKING pg_advisory_xact_lock instead — see joinQueue's own comment for why. */
const JOIN_QUEUE_LOCK_KEY = 727_100_04;

export type QueueConfig = typeof gameQueueConfig.$inferSelect;
export type QueueEntry = typeof gameQueueEntries.$inferSelect;

export async function getQueueConfig(db: Database): Promise<QueueConfig> {
  const [row] = await db
    .select()
    .from(gameQueueConfig)
    .where(eq(gameQueueConfig.id, CONFIG_ROW_ID));
  if (row) return row;
  // Race-safe first-read insert, same onConflictDoNothing dance as credits.ts's getCreditsConfig/
  // tip-cup.ts's getTipCupConfig — two concurrent first reads (e.g. a chat join landing the same
  // moment as a dashboard page load) both attempt this insert; onConflictDoNothing lets the loser
  // silently no-op instead of throwing, then both re-select the now-guaranteed-to-exist row.
  await db
    .insert(gameQueueConfig)
    .values({ id: CONFIG_ROW_ID })
    .onConflictDoNothing({ target: gameQueueConfig.id });
  const [created] = await db
    .select()
    .from(gameQueueConfig)
    .where(eq(gameQueueConfig.id, CONFIG_ROW_ID));
  return created;
}

export async function updateQueueConfig(
  db: Database,
  patch: Partial<Pick<QueueConfig, 'maxSize'>>,
): Promise<QueueConfig> {
  await getQueueConfig(db); // ensure the row exists before updating it
  const [row] = await db
    .update(gameQueueConfig)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(gameQueueConfig.id, CONFIG_ROW_ID))
    .returning();
  return row;
}

/** FIFO order — joinedAt ascending, since there's no separate position column (see schema.ts's
 * own comment on gameQueueEntries for why). */
export async function listQueue(db: Database): Promise<QueueEntry[]> {
  return db.select().from(gameQueueEntries).orderBy(asc(gameQueueEntries.joinedAt));
}

/** 1-indexed position for a given platform+userId, or null if they aren't currently queued.
 * Computed from listQueue's own ordering rather than a separate COUNT query, since a queue is
 * expected to stay small (tens, not thousands, of entries) and this keeps "position" and "list"
 * guaranteed to agree with each other by construction. */
export async function getQueuePosition(
  db: Database,
  platform: string,
  userId: string,
): Promise<number | null> {
  const entries = await listQueue(db);
  const index = entries.findIndex((e) => e.platform === platform && e.userId === userId);
  return index === -1 ? null : index + 1;
}

/**
 * Attempts to add a viewer to the queue. Checks the configured max size and existing membership
 * inside the same transaction as the insert, so two concurrent !join calls near the cap (or from
 * the same viewer double-firing) can't both succeed past the limit or double-enter.
 */
/** M5 in the engineering review: the maxSize check below (`current.length >= config.maxSize`) was
 * a plain COUNT-then-INSERT inside a transaction — under READ COMMITTED, two concurrent joins can
 * both read "queue not yet full" before either commits, letting the queue exceed maxSize. Unlike
 * addRaffleEntry/addPollVote's duplicate-check races (fixable with a unique index +
 * onConflictDoNothing, since "does this exact row exist" is a point lookup), "is the queue at
 * capacity" is a COUNT threshold, which a unique index can't express. A blocking Postgres advisory
 * lock (not the try-lock scheduler.ts uses for its skip-if-busy background loops) serializes every
 * joinQueue call against every other one, so the count each call sees is always accurate for
 * anything already committed — the queue can never exceed maxSize regardless of how many joins
 * race concurrently. */
export async function joinQueue(
  db: Database,
  entry: Omit<typeof gameQueueEntries.$inferInsert, 'id' | 'joinedAt'>,
): Promise<{ ok: boolean; error?: 'full' | 'already-queued'; position?: number }> {
  const config = await getQueueConfig(db);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${JOIN_QUEUE_LOCK_KEY})`);
    const [existing] = await tx
      .select()
      .from(gameQueueEntries)
      .where(
        and(
          eq(gameQueueEntries.platform, entry.platform),
          eq(gameQueueEntries.userId, entry.userId),
        ),
      )
      .limit(1);
    if (existing) return { ok: false, error: 'already-queued' as const };

    const current = await tx
      .select()
      .from(gameQueueEntries)
      .orderBy(asc(gameQueueEntries.joinedAt));
    if (current.length >= config.maxSize) return { ok: false, error: 'full' as const };

    await tx.insert(gameQueueEntries).values(entry);
    return { ok: true, position: current.length + 1 };
  });
}

/** Self-removal — a viewer leaving their own spot in line (not currently wired to a chat command
 * per the D4 spec, but exposed for the dashboard/future use, same shape as removeFromQueue). */
export async function leaveQueue(db: Database, platform: string, userId: string): Promise<boolean> {
  const result = await db
    .delete(gameQueueEntries)
    .where(and(eq(gameQueueEntries.platform, platform), eq(gameQueueEntries.userId, userId)));
  return (result.rowCount ?? 0) > 0;
}

/** Mod removing a specific viewer by username — case-insensitive, same ilike lookup shape as
 * loyalty.ts's findLoyaltyAccountByUsername, since a mod only has a typed username to go on, not
 * a userId. Removes across every platform matching that username rather than requiring the mod
 * to also specify which platform, since a streamer running multi-platform chat rarely has two
 * different-platform viewers sharing the exact same username in their queue at once, and if they
 * do, removing both is the safer default over silently picking one. */
export async function removeFromQueue(db: Database, username: string): Promise<QueueEntry[]> {
  const removed = await db
    .delete(gameQueueEntries)
    .where(ilike(gameQueueEntries.username, username))
    .returning();
  return removed;
}

/** Dequeues and returns the oldest (FIFO-first) entry, for a mod's "bring in next" action. Returns
 * null if the queue is empty.
 *
 * `FOR UPDATE SKIP LOCKED` on the select (M4 in the engineering review): the previous version
 * SELECTed then DELETEd with no lock, so two concurrent pops (two mods hitting "next" at once, or
 * a double-click) could both SELECT the same row before either DELETEd it — both would return the
 * same viewer as "popped", and the second DELETE would silently remove 0 rows rather than error.
 * SKIP LOCKED makes a second concurrent transaction select the NEXT unlocked row instead of
 * blocking on (or racing) the first transaction's already-locked one, so two concurrent pops
 * always return two different entries. */
export async function popNextInQueue(db: Database): Promise<QueueEntry | null> {
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(gameQueueEntries)
      .orderBy(asc(gameQueueEntries.joinedAt))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next) return null;
    await tx.delete(gameQueueEntries).where(eq(gameQueueEntries.id, next.id));
    return next;
  });
}

/** Wipes the whole queue — the manual "fresh start" clear button/`!queue clear` command. Does
 * NOT touch gameQueueConfig; the max-size setting survives a clear. */
export async function clearQueue(db: Database): Promise<number> {
  const result = await db.delete(gameQueueEntries);
  return result.rowCount ?? 0;
}
