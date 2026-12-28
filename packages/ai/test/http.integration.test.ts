/**
 * Real-Postgres integration tests for packages/ai/src/http.ts — persona reads, test-prompt
 * (memory and memory-less paths), and the memory viewer/clear routes. Same real-app+fetch
 * pattern as packages/core/test/http.integration.test.ts (see that file's own header comment
 * for the rationale on not adding a supertest dependency).
 */
import type { AddressInfo } from 'node:net';
import type { Database } from '@streamtool/db';
import { personas } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import type { ChatEngine } from '../src/engines/index.js';
import { createHttpApp } from '../src/http.js';
import type { RespondDeps } from '../src/respond.js';

function fakeRedis(): Redis {
  return { ping: vi.fn().mockResolvedValue('PONG') } as unknown as Redis;
}

function fakeEngine(): ChatEngine {
  return { checkHealth: vi.fn(), chat: vi.fn().mockResolvedValue('a generated reply') };
}

describe('ai http API (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;
  let db: Database;
  let engine: ChatEngine | undefined;
  let server: ReturnType<ReturnType<typeof createHttpApp>['listen']>;
  let baseUrl: string;
  let personaId: number;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
    engine = fakeEngine();
    const deps: RespondDeps = { db, publisher: fakeRedis(), engine: engine as ChatEngine };
    const app = createHttpApp(deps, () => engine);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    const [row] = await db
      .insert(personas)
      .values({ name: 'TestPersona', systemPrompt: 'Be helpful.', ollamaModel: 'llama3' })
      .returning();
    personaId = row.id;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function get(path: string) {
    return fetch(`${baseUrl}${path}`);
  }
  async function post(path: string, body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function del(path: string) {
    return fetch(`${baseUrl}${path}`, { method: 'DELETE' });
  }

  describe('/health and /ready', () => {
    it('reports ok on /health', async () => {
      const res = await get('/health');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ service: 'ai', status: 'ok' });
    });

    it('reports ok on /ready when Postgres and Redis are reachable', async () => {
      expect((await get('/ready')).status).toBe(200);
    });
  });

  describe('/engine/status', () => {
    it('reports configured:false when no engine is resolved', async () => {
      engine = undefined;
      const res = await get('/engine/status');
      expect(await res.json()).toEqual({ configured: false });
    });

    it('reports configured:true with the engine health status', async () => {
      (engine as ChatEngine).checkHealth = vi
        .fn()
        .mockResolvedValue({ ok: true, models: ['llama3'] });
      const res = await get('/engine/status');
      expect(await res.json()).toEqual({ configured: true, ok: true, models: ['llama3'] });
    });
  });

  describe('/personas', () => {
    it('lists personas', async () => {
      const list = await (await get('/personas')).json();
      expect(list.some((p: { id: number }) => p.id === personaId)).toBe(true);
    });

    it('fetches a single persona by id', async () => {
      const persona = await (await get(`/personas/${personaId}`)).json();
      expect(persona.id).toBe(personaId);
      expect(persona.name).toBe('TestPersona');
    });

    it('404s for a missing persona', async () => {
      expect((await get('/personas/999999')).status).toBe(404);
    });
  });

  describe('/personas/:id/test', () => {
    it('returns 503 when no engine is configured', async () => {
      engine = undefined;
      const res = await post(`/personas/${personaId}/test`, { message: 'hi' });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error).toMatch(/No AI provider is configured/);
    });

    it('404s for a missing persona', async () => {
      const res = await post('/personas/999999/test', { message: 'hi' });
      expect(res.status).toBe(404);
    });

    it('generates without memory when no scopeKey is given', async () => {
      const res = await post(`/personas/${personaId}/test`, { message: 'hello there' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ text: 'a generated reply' });

      // No memory should have been persisted.
      const memory = await (await get(`/personas/${personaId}/memory`)).json();
      expect(memory).toEqual([]);
    });

    it('generates with memory and persists it when a scopeKey is given', async () => {
      const res = await post(`/personas/${personaId}/test`, {
        message: 'remember this',
        scopeKey: 'test-scope',
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ text: 'a generated reply' });

      const memory = await (await get(`/personas/${personaId}/memory/test-scope`)).json();
      expect(memory.messages).toEqual([
        { role: 'user', content: 'remember this' },
        { role: 'assistant', content: 'a generated reply' },
      ]);
    });

    it('returns 502 when the engine throws', async () => {
      (engine as ChatEngine).chat = vi.fn().mockRejectedValue(new Error('engine exploded'));
      const res = await post(`/personas/${personaId}/test`, { message: 'hi' });
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toBe('engine exploded');
    });
  });

  describe('/personas/:id/memory', () => {
    it('lists memory scopes with message counts', async () => {
      await post(`/personas/${personaId}/test`, { message: 'a', scopeKey: 'scope-a' });
      await post(`/personas/${personaId}/test`, { message: 'b', scopeKey: 'scope-b' });

      const scopes = await (await get(`/personas/${personaId}/memory`)).json();
      const byKey = Object.fromEntries(
        scopes.map((s: { scopeKey: string; messageCount: number }) => [s.scopeKey, s.messageCount]),
      );
      expect(byKey).toEqual({ 'scope-a': 2, 'scope-b': 2 });
    });

    it('deletes a single scope', async () => {
      await post(`/personas/${personaId}/test`, { message: 'a', scopeKey: 'scope-a' });

      const deleteRes = await del(`/personas/${personaId}/memory/scope-a`);
      expect(deleteRes.status).toBe(204);

      const memory = await (await get(`/personas/${personaId}/memory/scope-a`)).json();
      expect(memory.messages).toEqual([]);
    });

    it('deletes every scope for a persona when no scopeKey is given', async () => {
      await post(`/personas/${personaId}/test`, { message: 'a', scopeKey: 'scope-a' });
      await post(`/personas/${personaId}/test`, { message: 'b', scopeKey: 'scope-b' });

      const deleteRes = await del(`/personas/${personaId}/memory`);
      expect(deleteRes.status).toBe(204);

      expect(await (await get(`/personas/${personaId}/memory`)).json()).toEqual([]);
    });
  });
});
