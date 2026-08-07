/**
 * Real-Postgres integration tests for C5 (engineering review): the retention prune
 * (repo/logs.ts's pruneOldLogs, wired in scheduler.ts's startRetentionPruneLoop) filters
 * chat_messages on `timestamp`, which had no supporting index — a live EXPLAIN showed a full
 * sequential scan on every prune batch. The fix added chat_messages_timestamp_idx (see
 * packages/db/drizzle/0034_add_chat_messages_timestamp_idx_drop_events_type_idx.sql) and stopped
 * wrapping the whole multi-batch prune in one outer transaction (see startRetentionPruneLoop's own
 * doc comment in scheduler.ts for why that mattered). This file proves the prune's actual
 * behavior — correct rows deleted, batching still works, and the new index is what Postgres
 * actually uses — against a real Postgres via Testcontainers rather than a mocked db.
 */
import type { Database } from '@streamtool/db';
import { chatMessages, events } from '@streamtool/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { pruneOldLogs } from '../src/repo/logs.js';

const DAY_MS = 24 * 60 * 60 * 1000;

async function seedChatMessage(db: Database, ageMs: number, username = 'seed') {
  await db.execute(sql`
    INSERT INTO chat_messages (platform, user_id, username, content, "timestamp")
    VALUES ('twitch', 'u1', ${username}, 'hi', NOW() - ${sql.raw(`interval '${ageMs} milliseconds'`)})
  `);
}

async function seedEvent(db: Database, ageMs: number) {
  await db.execute(sql`
    INSERT INTO events (platform, type, created_at)
    VALUES ('twitch', 'follow', NOW() - ${sql.raw(`interval '${ageMs} milliseconds'`)})
  `);
}

describe('retention prune (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  it('deletes only rows older than the retention cutoff, for both chat_messages and events', async () => {
    const db = testDb.db;
    await seedChatMessage(db, 20 * DAY_MS, 'old'); // older than 14-day cutoff — deleted
    await seedChatMessage(db, 1 * DAY_MS, 'recent'); // within cutoff — kept
    await seedEvent(db, 20 * DAY_MS);
    await seedEvent(db, 1 * DAY_MS);

    const result = await pruneOldLogs(db, 14);
    expect(result).toEqual({ chatMessagesDeleted: 1, eventsDeleted: 1 });

    const remainingChat = await db.select().from(chatMessages);
    expect(remainingChat).toHaveLength(1);
    expect(remainingChat[0]?.username).toBe('recent');

    const remainingEvents = await db.select().from(events);
    expect(remainingEvents).toHaveLength(1);
  });

  it('deletes nothing when every row is within the retention window', async () => {
    const db = testDb.db;
    await seedChatMessage(db, 1 * DAY_MS);
    await seedEvent(db, 1 * DAY_MS);

    const result = await pruneOldLogs(db, 14);
    expect(result).toEqual({ chatMessagesDeleted: 0, eventsDeleted: 0 });
  });

  it('deletes across multiple batches when the backlog exceeds one batch', async () => {
    // PRUNE_BATCH_SIZE (repo/logs.ts) is 10_000 — too large to seed per-row in a reasonable test
    // runtime, so this seeds via a single generate_series INSERT (fast) and asserts the batching
    // loop actually drains everything rather than stopping after one partial batch. 10_005 rows:
    // one full 10_000-row batch plus a second, smaller batch, to exercise the "loop again if the
    // last batch was full" condition in pruneInBatches.
    const db = testDb.db;
    const oldRowCount = 10_005;
    await db.execute(sql`
      INSERT INTO chat_messages (platform, user_id, username, content, "timestamp")
      SELECT 'twitch', 'u' || g, 'user' || g, 'msg', NOW() - interval '20 days'
      FROM generate_series(1, ${oldRowCount}) AS g
    `);
    await seedChatMessage(db, 1 * DAY_MS, 'recent');

    const result = await pruneOldLogs(db, 14);
    expect(result.chatMessagesDeleted).toBe(oldRowCount);

    const remaining = await db.select().from(chatMessages);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.username).toBe('recent');
  }, 30_000);

  it('uses an index scan (not a sequential scan) against chat_messages_timestamp_idx', async () => {
    const db = testDb.db;
    // ANALYZE so the planner has real statistics to work with — on a freshly-migrated, empty-ish
    // table Postgres can otherwise still pick a seq scan simply because the table is tiny, which
    // would make this assertion flaky rather than meaningful. Mostly-recent rows with only a
    // small old minority makes the retention filter genuinely selective, which is what actually
    // gives the planner a reason to prefer the index over a scan — an even/majority-old split
    // (as the prune's real target backlog would be) is exactly the case where Postgres correctly
    // prefers a seq scan instead, so this deliberately mirrors "prune runs regularly, most rows
    // are recent" rather than "years of unpruned backlog."
    await db.execute(sql`
      INSERT INTO chat_messages (platform, user_id, username, content, "timestamp")
      SELECT 'twitch', 'u' || g, 'user' || g, 'msg', NOW() - interval '1 day'
      FROM generate_series(1, 20000) AS g
    `);
    await db.execute(sql`
      INSERT INTO chat_messages (platform, user_id, username, content, "timestamp")
      SELECT 'twitch', 'old' || g, 'olduser' || g, 'msg', NOW() - interval '20 days'
      FROM generate_series(1, 50) AS g
    `);
    await db.execute(sql`ANALYZE chat_messages`);

    const plan = await db.execute(sql`
      EXPLAIN SELECT id FROM chat_messages WHERE "timestamp" < NOW() - interval '14 days' LIMIT 10000
    `);
    const planText = plan.rows
      .map((r) => Object.values(r as Record<string, unknown>)[0])
      .join('\n');
    expect(planText).toContain('chat_messages_timestamp_idx');
    expect(planText).not.toMatch(/Seq Scan on chat_messages/);
  });
});
