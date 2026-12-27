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
    await repo.paintPixel(db, { x: 1, y: 2, colour: '#ff1493', ...who });
    await repo.paintPixel(db, { x: 1, y: 2, colour: '#39ff14', ...who });
    await repo.paintPixel(db, { x: 40, y: 2, colour: '#39ff14', ...who });
    expect(await repo.listPixels(db, { width: 32, height: 18 })).toEqual([
      { x: 1, y: 2, colour: '#39ff14' },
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
