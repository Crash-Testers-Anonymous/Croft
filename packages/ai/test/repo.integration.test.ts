/**
 * Real-Postgres integration tests for packages/ai/src/repo.ts — specifically appendMemory's
 * SELECT ... FOR UPDATE + upsert locking (concurrency-sensitive, not meaningfully verifiable via
 * mocks) and the message-trimming behavior it depends on for MAX_MEMORY_MESSAGES.
 */
import { personas } from '@streamtool/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import * as repo from '../src/repo.js';

describe('ai repo.ts (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;
  let personaId: number;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
    const [row] = await testDb.db
      .insert(personas)
      .values({
        name: 'TestPersona',
        systemPrompt: 'Be helpful.',
        ollamaModel: 'llama3',
      })
      .returning();
    personaId = row.id;
  });

  describe('listPersonas / listEnabledPersonas / getPersona', () => {
    it('lists all personas ordered by id, and only enabled ones via listEnabledPersonas', async () => {
      const [disabled] = await testDb.db
        .insert(personas)
        .values({
          name: 'DisabledPersona',
          systemPrompt: 'x',
          ollamaModel: 'llama3',
          enabled: false,
        })
        .returning();

      const all = await repo.listPersonas(testDb.db);
      expect(all.map((p) => p.id)).toEqual([personaId, disabled.id]);

      const enabled = await repo.listEnabledPersonas(testDb.db);
      expect(enabled.map((p) => p.id)).toEqual([personaId]);
    });

    it('getPersona returns undefined for a missing id', async () => {
      expect(await repo.getPersona(testDb.db, 999_999)).toBeUndefined();
    });
  });

  describe('loadMemory / appendMemory', () => {
    it('returns an empty array when no memory row exists yet', async () => {
      expect(await repo.loadMemory(testDb.db, personaId, 'scope-1')).toEqual([]);
    });

    it('creates a memory row on first append and reads it back', async () => {
      await repo.appendMemory(testDb.db, personaId, 'scope-1', [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello!' },
      ]);

      const messages = await repo.loadMemory(testDb.db, personaId, 'scope-1');
      expect(messages).toEqual([
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello!' },
      ]);
    });

    it('accumulates across multiple appends to the same scope', async () => {
      await repo.appendMemory(testDb.db, personaId, 'scope-1', [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'first reply' },
      ]);
      await repo.appendMemory(testDb.db, personaId, 'scope-1', [
        { role: 'user', content: 'second' },
        { role: 'assistant', content: 'second reply' },
      ]);

      const messages = await repo.loadMemory(testDb.db, personaId, 'scope-1');
      expect(messages).toEqual([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'first reply' },
        { role: 'user', content: 'second' },
        { role: 'assistant', content: 'second reply' },
      ]);
    });

    it('trims to the most recent MAX_MEMORY_MESSAGES (40), dropping the oldest first', async () => {
      // 21 appends x 2 messages each = 42 messages total, should trim to the newest 40.
      for (let i = 0; i < 21; i++) {
        await repo.appendMemory(testDb.db, personaId, 'scope-1', [
          { role: 'user', content: `msg-${i}` },
          { role: 'assistant', content: `reply-${i}` },
        ]);
      }

      const messages = await repo.loadMemory(testDb.db, personaId, 'scope-1');
      expect(messages).toHaveLength(40);
      // The oldest exchange (msg-0/reply-0) should have been trimmed off; msg-1 should survive.
      expect(messages[0]).toEqual({ role: 'user', content: 'msg-1' });
      expect(messages.at(-1)).toEqual({ role: 'assistant', content: 'reply-20' });
    });

    it('keeps separate scopeKeys for the same persona fully independent', async () => {
      await repo.appendMemory(testDb.db, personaId, 'scope-a', [
        { role: 'user', content: 'in scope a' },
      ]);
      await repo.appendMemory(testDb.db, personaId, 'scope-b', [
        { role: 'user', content: 'in scope b' },
      ]);

      expect(await repo.loadMemory(testDb.db, personaId, 'scope-a')).toEqual([
        { role: 'user', content: 'in scope a' },
      ]);
      expect(await repo.loadMemory(testDb.db, personaId, 'scope-b')).toEqual([
        { role: 'user', content: 'in scope b' },
      ]);
    });

    it('serializes concurrent appends to the same scope without losing either exchange', async () => {
      // Two "simultaneous" appends (e.g. full-chat-mode firing twice back-to-back) must both
      // land — the FOR UPDATE row lock in appendMemory is what prevents the second write's
      // read-modify-write from clobbering the first's already-committed exchange.
      await Promise.all([
        repo.appendMemory(testDb.db, personaId, 'scope-race', [
          { role: 'user', content: 'race-a-user' },
          { role: 'assistant', content: 'race-a-reply' },
        ]),
        repo.appendMemory(testDb.db, personaId, 'scope-race', [
          { role: 'user', content: 'race-b-user' },
          { role: 'assistant', content: 'race-b-reply' },
        ]),
      ]);

      const messages = await repo.loadMemory(testDb.db, personaId, 'scope-race');
      expect(messages).toHaveLength(4);
      const contents = messages.map((m) => m.content);
      expect(contents).toEqual(
        expect.arrayContaining(['race-a-user', 'race-a-reply', 'race-b-user', 'race-b-reply']),
      );
    });
  });

  describe('listMemoryScopes / clearMemory', () => {
    it('summarizes every scope for a persona with message counts', async () => {
      await repo.appendMemory(testDb.db, personaId, 'scope-1', [{ role: 'user', content: 'a' }]);
      await repo.appendMemory(testDb.db, personaId, 'scope-2', [
        { role: 'user', content: 'b' },
        { role: 'assistant', content: 'c' },
      ]);

      const scopes = await repo.listMemoryScopes(testDb.db, personaId);
      const byKey = Object.fromEntries(scopes.map((s) => [s.scopeKey, s.messageCount]));
      expect(byKey).toEqual({ 'scope-1': 1, 'scope-2': 2 });
    });

    it('clears only the given scope when scopeKey is provided', async () => {
      await repo.appendMemory(testDb.db, personaId, 'scope-1', [{ role: 'user', content: 'a' }]);
      await repo.appendMemory(testDb.db, personaId, 'scope-2', [{ role: 'user', content: 'b' }]);

      await repo.clearMemory(testDb.db, personaId, 'scope-1');

      expect(await repo.loadMemory(testDb.db, personaId, 'scope-1')).toEqual([]);
      expect(await repo.loadMemory(testDb.db, personaId, 'scope-2')).toEqual([
        { role: 'user', content: 'b' },
      ]);
    });

    it('clears every scope for the persona when scopeKey is omitted', async () => {
      await repo.appendMemory(testDb.db, personaId, 'scope-1', [{ role: 'user', content: 'a' }]);
      await repo.appendMemory(testDb.db, personaId, 'scope-2', [{ role: 'user', content: 'b' }]);

      await repo.clearMemory(testDb.db, personaId);

      expect(await repo.listMemoryScopes(testDb.db, personaId)).toEqual([]);
    });
  });
});
