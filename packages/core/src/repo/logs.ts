/**
 * Chat/event log writers (opt-in — see settings.ts's getLoggingSettings) and retention pruning.
 * Split out of what used to be one 924-line repo.ts — see this directory's own index.ts
 * (repo.ts) for the split rationale.
 */
import { chatMessages, type Database, events } from '@streamtool/db';
import { and, eq, isNull, sql } from 'drizzle-orm';

// --- Chat log writer (opt-in — see settings.ts's getLoggingSettings) ---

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

/** Multi-row variant of insertChatMessage — one INSERT for the whole batch instead of one
 * round-trip per row. See write-batcher.ts (H3 in the engineering review) for the buffering
 * that feeds this; `timestamp` is passed explicitly (captured when each message actually
 * arrived) rather than left to the column's defaultNow(), since a batch can sit buffered for up
 * to CORE_WRITE_BATCH_INTERVAL_MS before this runs — defaultNow() at flush time would cluster
 * every buffered message's timestamp at the flush instant instead of its real arrival time. */
export async function insertChatMessages(
  db: Database,
  rows: Array<{
    platform: string;
    sessionId: number | null;
    userId: string;
    username: string;
    displayName: string | null;
    content: string;
    timestamp: Date;
  }>,
): Promise<void> {
  if (rows.length === 0) return;
  await db.insert(chatMessages).values(rows);
}

/** Whether this very row is stored: tells if a batch whose answer was lost was written. */
export async function chatMessageExists(
  db: Database,
  row: { platform: string; userId: string; timestamp: Date; content: string },
): Promise<boolean> {
  const [found] = await db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.timestamp, row.timestamp),
        eq(chatMessages.platform, row.platform),
        eq(chatMessages.userId, row.userId),
        eq(chatMessages.content, row.content),
      ),
    )
    .limit(1);
  return !!found;
}

// --- Event log writer (opt-in — see settings.ts's getLoggingSettings) ---

/** Like chatMessageExists. */
export async function eventLogExists(
  db: Database,
  row: { platform: string; type: string; sourceUserId: string | null; createdAt: Date },
): Promise<boolean> {
  const [found] = await db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.createdAt, row.createdAt),
        eq(events.type, row.type),
        eq(events.platform, row.platform),
        row.sourceUserId === null
          ? isNull(events.sourceUserId)
          : eq(events.sourceUserId, row.sourceUserId),
      ),
    )
    .limit(1);
  return !!found;
}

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

/** Multi-row variant of insertEventLog — see insertChatMessages' doc comment above, same
 * reasoning applies here (one INSERT per batch, explicit createdAt captured at arrival time). */
export async function insertEventLogs(
  db: Database,
  rows: Array<{
    platform: string;
    type: string;
    sourceUserId: string | null;
    sourceUsername: string | null;
    data: Record<string, unknown>;
    createdAt: Date;
  }>,
): Promise<void> {
  if (rows.length === 0) return;
  await db.insert(events).values(rows);
}

// --- Retention pruning (chat_messages / events) ---
//
// Deletes rows older than retentionDays — see scheduler.ts's startRetentionPruneLoop for the
// setInterval wiring. Returns counts for logging/testing.
//
// Chunked, not a single bulk DELETE: `events` is an append-only, high-volume firehose (TikTok
// `like`/`share` alone can be 10k+ rows/stream — see DEFAULT_RETENTION_DAYS' own comment in
// scheduler.ts), so on a self-hosted install that's gone a while without pruning (a fresh
// deploy of this fix, or DEFAULT_RETENTION_DAYS having just been lowered), a plain
// `DELETE ... WHERE created_at < cutoff` can be a single multi-million-row transaction — long
// enough to bloat the table, starve autovacuum, and hold a lock other queries (including the
// dashboard's own polling reads) block behind for its entire duration. Deleting in bounded
// batches with a short yield between each keeps every individual statement fast and lets other
// queries interleave, at the cost of the overall prune taking longer wall-clock time — an
// acceptable trade for a background job with no user waiting on it.
const PRUNE_BATCH_SIZE = 10_000;
/** Yield between batches so a long prune run (many batches back-to-back after a large backlog)
 * doesn't monopolize the pool's connection or keep autovacuum permanently starved out — a small
 * pause is enough for other queued queries on the same connection pool to get a turn. */
const PRUNE_BATCH_DELAY_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Deletes rows from `table` (via a raw, parameterized DELETE ... WHERE id IN (subquery LIMIT n))
 * older than `cutoff`, one bounded batch at a time, until nothing older than the cutoff remains.
 * Table/column/pk names are interpolated via drizzle's `sql` identifier helpers (not user input —
 * always one of the two hardcoded tables below), so this isn't string-built from anything outside
 * this file. Returns the total rows deleted across every batch. */
async function pruneInBatches(
  db: Database,
  table: typeof chatMessages | typeof events,
  timestampColumn: typeof chatMessages.timestamp | typeof events.createdAt,
  idColumn: typeof chatMessages.id | typeof events.id,
  cutoff: Date,
): Promise<number> {
  let total = 0;
  for (;;) {
    const result = await db.execute(sql`
      DELETE FROM ${table}
      WHERE ${idColumn} IN (
        SELECT ${idColumn} FROM ${table}
        WHERE ${timestampColumn} < ${cutoff}
        LIMIT ${PRUNE_BATCH_SIZE}
      )
    `);
    const deleted = result.rowCount ?? 0;
    total += deleted;
    if (deleted < PRUNE_BATCH_SIZE) break; // fewer than a full batch — nothing older left
    await sleep(PRUNE_BATCH_DELAY_MS);
  }
  return total;
}

export async function pruneOldLogs(
  db: Database,
  retentionDays: number,
): Promise<{ chatMessagesDeleted: number; eventsDeleted: number }> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const chatMessagesDeleted = await pruneInBatches(
    db,
    chatMessages,
    chatMessages.timestamp,
    chatMessages.id,
    cutoff,
  );
  const eventsDeleted = await pruneInBatches(db, events, events.createdAt, events.id, cutoff);
  return { chatMessagesDeleted, eventsDeleted };
}
