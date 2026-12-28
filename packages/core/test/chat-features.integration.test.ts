/** Highlight, Q&A, badge and pixel storage against a real Postgres. */
import { chatRecent, chatRemoved, qnaQuestions } from '@streamtool/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { startChatFeatureCleanup } from '../src/chat-features.js';
import * as repo from '../src/repo/chat-features.js';

const message = (n: number, userId = 'u1', platform = 'twitch') => ({
  platform,
  messageId: `m${n}`,
  userId,
  username: userId === 'u1' ? 'alice' : 'bob',
  displayName: userId === 'u1' ? 'Alice' : 'Bob',
  content: `hello ${n}`,
  userLevel: 'everyone',
});

describe('chat feature storage', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 90_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
  });

  it('keeps only the newest messages, and none older than two hours', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(0));
    await db.update(chatRecent).set({ createdAt: sql`now() - interval '3 hours'` });
    for (let i = 1; i <= repo.RECENT_MAX + 5; i++) await repo.recordChatMessage(db, message(i));
    const rows = await repo.listRecent(db, 1000);
    expect(rows).toHaveLength(repo.RECENT_MAX);
    expect(rows[0].messageId).toBe(`m${repo.RECENT_MAX + 5}`);
    expect(rows.some((r) => r.messageId === 'm0')).toBe(false);
  });

  it('never gives out a message older than two hours, even when chat went quiet', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(1));
    const [row] = await repo.listRecent(db);
    await db.update(chatRecent).set({ createdAt: sql`now() - interval '3 hours'` });
    expect(await repo.listRecent(db)).toEqual([]);
    expect(await repo.getRecent(db, row.id)).toBeNull();
    expect(await repo.findRecentByMessageId(db, 'twitch', 'm1')).toBeNull();
    expect(await repo.latestByUser(db, 'twitch', 'alice')).toBeNull();
  });

  it('a late ban or /clear removes only what is older than itself', async () => {
    const { db } = testDb;
    const at = (seconds: number) => new Date(Date.now() - 60_000 + seconds * 1000);
    await repo.recordChatMessage(db, { ...message(1), createdAt: at(0) });
    await repo.recordChatMessage(db, { ...message(2), createdAt: at(20) });
    await repo.setHighlight(db, { ...message(2), kind: 'message', questionId: null });
    await repo.addQuestion(db, { ...message(3), content: 'still there?' });
    const ban = { platform: 'twitch', userId: message(1).userId };
    expect(await repo.applyRemoval(db, ban, at(10), true)).toEqual({
      highlightHidden: false,
      questionsRemoved: 0,
    });
    await repo.applyRemoval(db, { platform: 'twitch', all: true }, at(10), true);
    expect((await repo.listRecent(db)).map((r) => r.messageId)).toEqual(['m2']);
    // What was written before the ban counts as removed, what came later does not.
    const line = (seconds: number) =>
      repo.removedSince(
        db,
        { platform: 'twitch', source: message(9), data: {} } as never,
        at(seconds),
      );
    expect([await line(5), await line(15)]).toEqual([true, false]);
  });

  it('finds the latest message of a viewer by username or display name', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(1));
    await repo.recordChatMessage(db, message(2));
    await repo.recordChatMessage(db, message(3, 'u2'));
    expect((await repo.latestByUser(db, 'twitch', 'ALICE'))?.messageId).toBe('m2');
    expect(await repo.latestByUser(db, 'youtube', 'alice')).toBeNull();
  });

  it('takes a deleted message out of the buffer, the highlight and the questions', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(1));
    await repo.recordChatMessage(db, message(2));
    await repo.setHighlight(db, { ...message(1), kind: 'message', questionId: null });
    await repo.addQuestion(db, message(1));

    const result = await repo.applyRemoval(db, { platform: 'twitch', messageId: 'm1' });

    expect(result).toEqual({ highlightHidden: true, questionsRemoved: 1 });
    expect((await repo.listRecent(db)).map((r) => r.messageId)).toEqual(['m2']);
    expect(await repo.getHighlight(db)).toBeNull();
    expect(await repo.listQuestions(db)).toEqual([]);
  });

  it('takes everything of a timed-out viewer, and nothing of others', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(1));
    await repo.recordChatMessage(db, message(2, 'u2'));
    await repo.addQuestion(db, message(1));
    await repo.addQuestion(db, message(2, 'u2'));
    await repo.setHighlight(db, { ...message(2, 'u2'), kind: 'message', questionId: null });

    const result = await repo.applyRemoval(db, { platform: 'twitch', userId: 'u1' });

    expect(result).toEqual({ highlightHidden: false, questionsRemoved: 1 });
    expect((await repo.listRecent(db)).map((r) => r.userId)).toEqual(['u2']);
    expect(await repo.getHighlight(db)).not.toBeNull();
  });

  it('a chat clear wipes only that platform', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(1));
    await repo.recordChatMessage(db, message(2, 'u2', 'youtube'));
    await repo.applyRemoval(db, { platform: 'twitch', all: true });
    expect((await repo.listRecent(db)).map((r) => r.platform)).toEqual(['youtube']);
  });

  it('a chat clear deletes no question, finished or waiting', async () => {
    const { db } = testDb;
    await repo.addQuestion(db, message(1));
    await repo.addQuestion(db, message(2, 'u2'));
    await repo.showQuestion(db, Number(await repo.oldestWaitingQuestion(db)));
    await repo.finishShownQuestion(db);
    await repo.applyRemoval(db, { platform: 'twitch', all: true });
    const statuses = (await db.select().from(qnaQuestions)).map((q) => q.status).sort();
    expect(statuses).toEqual(['done', 'queued']);
  });

  it('limits open questions per viewer and goes through them in order', async () => {
    const { db } = testDb;
    for (let i = 1; i <= repo.QUESTIONS_PER_USER; i++) {
      expect((await repo.addQuestion(db, message(i))).ok).toBe(true);
    }
    expect(await repo.addQuestion(db, message(9))).toEqual({ ok: false, reason: 'too-many' });
    await repo.addQuestion(db, message(10, 'u2'));

    const next = async () => {
      await repo.finishShownQuestion(db);
      const id = await repo.oldestWaitingQuestion(db);
      return id === null ? null : repo.showQuestion(db, id);
    };
    const first = await next();
    expect(first?.content).toBe('hello 1');
    const second = await next();
    expect(second?.content).toBe('hello 2');
    const open = await repo.listQuestions(db);
    expect(open.filter((q) => q.status === 'showing').map((q) => q.content)).toEqual(['hello 2']);
    expect(open.some((q) => q.content === 'hello 1')).toBe(false);
    expect(await repo.clearQuestions(db)).toBe(3);
  });

  it('paints over a pixel and clears the canvas', async () => {
    const { db } = testDb;
    const who = { platform: 'twitch', userId: 'u1' };
    await repo.paintPixel(db, { x: 1, y: 2, colour: '#38bdf8', ...who });
    await repo.paintPixel(db, { x: 1, y: 2, colour: '#fbbf24', ...who });
    await repo.paintPixel(db, { x: 40, y: 2, colour: '#fbbf24', ...who });
    expect(await repo.listPixels(db, { width: 32, height: 18 })).toEqual([
      { x: 1, y: 2, colour: '#fbbf24' },
    ]);
    await repo.clearPixels(db);
    expect(await repo.listPixels(db, { width: 32, height: 18 })).toEqual([]);
  });

  it('grants a badge once, without regard to case, and revokes it', async () => {
    const { db } = testDb;
    const badge = await repo.createBadge(db, { name: 'Winner', symbol: 'trophy' });
    expect(badge).not.toBeNull();
    expect(await repo.createBadge(db, { name: 'Winner' })).toBeNull();
    expect(await repo.grantBadge(db, 'winner', 'twitch', '@Alice')).toBe(true);
    expect(await repo.grantBadge(db, 'winner', 'twitch', 'alice')).toBe(true);
    expect(await repo.grantBadge(db, 'nope', 'twitch', 'alice')).toBe(false);
    expect(await repo.listGrants(db)).toHaveLength(1);
    expect(await repo.revokeBadge(db, 'Winner', 'twitch', 'ALICE')).toBe(true);
    expect(await repo.listGrants(db)).toEqual([]);
    await repo.deleteBadge(db, badge?.id ?? 0);
    expect(await repo.listBadges(db)).toEqual([]);
  });

  it('clears out finished questions, old chat and old removals on a timer', async () => {
    const { db } = testDb;
    await repo.recordChatMessage(db, message(1));
    await repo.addQuestion(db, message(1));
    await repo.addQuestion(db, message(2, 'u2'));
    await repo.showQuestion(db, (await repo.oldestWaitingQuestion(db)) as number);
    await repo.finishShownQuestion(db);
    await repo.applyRemoval(db, { platform: 'youtube', messageId: 'gone' });
    await db.update(chatRecent).set({ createdAt: sql`now() - interval '3 hours'` });
    await db.update(chatRemoved).set({ removedAt: sql`now() - interval '25 hours'` });

    const timer = startChatFeatureCleanup(db, 20);
    try {
      await vi.waitFor(async () => {
        expect(await db.select().from(chatRecent)).toEqual([]);
        expect(await db.select().from(chatRemoved)).toEqual([]);
        expect((await db.select().from(qnaQuestions)).map((q) => q.status)).toEqual(['queued']);
      });
    } finally {
      clearInterval(timer);
    }
  });
});
