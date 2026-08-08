/**
 * Real-Postgres integration test for repo/logs.ts's multi-row batch inserts (H3 in the
 * engineering review — write-batcher.ts buffers chat_messages/events rows and flushes each as
 * one multi-row INSERT instead of one round-trip per message; see that module's own doc comment
 * for the full rationale). Covers exactly the two new functions this pass added —
 * insertChatMessage/insertEventLog (the pre-existing single-row versions) already have equivalent
 * coverage via http.integration.test.ts's exercised routes.
 *
 * One shared testDb across every `it` below (beforeAll/afterAll), not one startTestDatabase()
 * call per test — createDb() is a process-wide singleton that throws if called twice with a
 * different DATABASE_URL in the same process (see client.ts's own guard), so every integration
 * test file in this repo shares one Testcontainers instance across its whole suite.
 */
import { chatMessages, events } from '@streamtool/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { insertChatMessages, insertEventLogs } from '../src/repo/logs.js';

describe('insertChatMessages / insertEventLogs (real Postgres via Testcontainers)', () => {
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

  it('writes every buffered chat message row in one call, preserving each explicit timestamp', async () => {
    const t1 = new Date('2026-01-01T00:00:00Z');
    const t2 = new Date('2026-01-01T00:00:01Z');
    await insertChatMessages(testDb.db, [
      {
        platform: 'twitch',
        sessionId: null,
        userId: 'u1',
        username: 'a',
        displayName: 'A',
        content: 'hi',
        timestamp: t1,
      },
      {
        platform: 'twitch',
        sessionId: null,
        userId: 'u2',
        username: 'b',
        displayName: 'B',
        content: 'yo',
        timestamp: t2,
      },
    ]);

    const rows = await testDb.db.select().from(chatMessages);
    expect(rows).toHaveLength(2);
    const byUser = new Map(rows.map((r) => [r.userId, r]));
    expect(byUser.get('u1')).toMatchObject({ content: 'hi' });
    expect(byUser.get('u1')?.timestamp.toISOString()).toBe(t1.toISOString());
    expect(byUser.get('u2')?.timestamp.toISOString()).toBe(t2.toISOString());
  });

  it('insertChatMessages is a no-op (no statement issued, no error) for an empty array', async () => {
    await expect(insertChatMessages(testDb.db, [])).resolves.toBeUndefined();
    expect(await testDb.db.select().from(chatMessages)).toHaveLength(0);
  });

  it('writes every buffered event log row in one call, preserving each explicit createdAt', async () => {
    const t1 = new Date('2026-01-01T00:00:00Z');
    await insertEventLogs(testDb.db, [
      {
        platform: 'twitch',
        type: 'cheer',
        sourceUserId: 'u1',
        sourceUsername: 'a',
        data: { bits: 100 },
        createdAt: t1,
      },
    ]);

    const [row] = await testDb.db.select().from(events);
    expect(row).toMatchObject({ type: 'cheer', data: { bits: 100 } });
    expect(row?.createdAt.toISOString()).toBe(t1.toISOString());
  });

  it('insertEventLogs is a no-op (no statement issued, no error) for an empty array', async () => {
    await expect(insertEventLogs(testDb.db, [])).resolves.toBeUndefined();
    expect(await testDb.db.select().from(events)).toHaveLength(0);
  });
});
