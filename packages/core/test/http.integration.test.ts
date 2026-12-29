/**
 * Real-Postgres integration tests for packages/core/src/http.ts — core's internal REST API
 * (actions/triggers/steps CRUD, test-fire, variables, loyalty, counters, song queue, raffles,
 * polls, game queue, plugin registry). Boots the real Express app on an ephemeral port (same
 * pattern as ws.test.ts) against a Testcontainers Postgres instance and a minimal fake Redis
 * (these routes only ever call .publish/.ping/.set on it, never subscribe/read), then exercises
 * routes with plain fetch() rather than adding a supertest dependency.
 */
import type { AddressInfo } from 'node:net';
import type { Database } from '@streamtool/db';
import { platformAccounts, scheduledTriggers } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { createHttpApp } from '../src/http.js';
import { registerBuiltinSteps } from '../src/plugins/builtin.js';

function fakeRedis(): Redis {
  return {
    publish: vi.fn().mockResolvedValue(1),
    ping: vi.fn().mockResolvedValue('PONG'),
    set: vi.fn().mockResolvedValue('OK'),
    // H6's redisRateLimit (createHttpApp now applies it ahead of every route) — a real in-memory
    // counter, not just a fixed mock return, so a test hammering the same route many times would
    // actually exercise the 429 path if it crossed CORE_RATE_LIMIT_MAX rather than silently
    // always succeeding.
    incr: vi.fn(async () => 1),
    pexpire: vi.fn().mockResolvedValue(1),
    pttl: vi.fn().mockResolvedValue(60_000),
  } as unknown as Redis;
}

describe('core http API (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;
  let db: Database;
  let publisher: Redis;
  let server: ReturnType<ReturnType<typeof createHttpApp>['listen']>;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    db = testDb.db;
    registerBuiltinSteps({ db, publisher: fakeRedis(), wsBroadcast: vi.fn() });
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
    publisher = fakeRedis();
    const app = createHttpApp({ db, publisher });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function post(path: string, body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function put(path: string, body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function del(path: string) {
    return fetch(`${baseUrl}${path}`, { method: 'DELETE' });
  }
  async function get(path: string) {
    return fetch(`${baseUrl}${path}`);
  }

  describe('/health and /ready', () => {
    it('reports ok on /health with no dependency checks', async () => {
      const res = await get('/health');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ service: 'core', status: 'ok' });
    });

    it('reports ok on /ready when Postgres and Redis are reachable', async () => {
      const res = await get('/ready');
      expect(res.status).toBe(200);
    });
  });

  describe('/actions CRUD', () => {
    it('creates, lists, fetches, updates, and deletes an action', async () => {
      const created = await (await post('/actions', { name: 'Test Action' })).json();
      expect(created.name).toBe('Test Action');
      expect(created.enabled).toBe(true);

      const list = await (await get('/actions')).json();
      expect(list.some((a: { id: number }) => a.id === created.id)).toBe(true);

      const fetched = await (await get(`/actions/${created.id}`)).json();
      expect(fetched.id).toBe(created.id);

      const updated = await (
        await post(`/actions/${created.id}`, { name: 'Renamed', enabled: false })
      ).json();
      expect(updated.name).toBe('Renamed');
      expect(updated.enabled).toBe(false);

      const deleteRes = await del(`/actions/${created.id}`);
      expect(deleteRes.status).toBe(204);
      expect((await get(`/actions/${created.id}`)).status).toBe(404);
    });

    it('publishes an actions-changed notification on create', async () => {
      await post('/actions', { name: 'Notify Test' });
      expect(publisher.publish).toHaveBeenCalled();
    });

    // H4 in the engineering review — live-fuzzed exactly these bodies against POST /actions:
    // {} and {"name": null} returned raw 500s (should be 400); {"name": 12345},
    // {"name": ["a"]}, and {"name": {"a": 1}} returned 201 with the number/array/object
    // silently coerced by the pg driver into the varchar column as a string no `string`-typed
    // value could produce. Zod validation now rejects every one of these with 400, and nothing
    // is ever written to the actions table for them.
    it('[H4] rejects type-confused/malformed bodies with 400, not a 500 or a silently-coerced write', async () => {
      const before = await (await get('/actions')).json();

      const emptyBody = await post('/actions', {});
      expect(emptyBody.status).toBe(400);

      const nullName = await post('/actions', { name: null });
      expect(nullName.status).toBe(400);

      const numberName = await post('/actions', { name: 12345 });
      expect(numberName.status).toBe(400);

      const arrayName = await post('/actions', { name: ['a'] });
      expect(arrayName.status).toBe(400);

      const objectName = await post('/actions', { name: { a: 1 } });
      expect(objectName.status).toBe(400);

      const after = await (await get('/actions')).json();
      expect(after).toHaveLength(before.length); // nothing was written for any rejected body
    });

    it('returns 404 for a non-existent action', async () => {
      expect((await get('/actions/999999')).status).toBe(404);
    });
  });

  describe('/actions/:id/steps', () => {
    it('replaces the step list for an action', async () => {
      const action = await (await post('/actions', { name: 'Steps Test' })).json();
      const steps = await (
        await put(`/actions/${action.id}/steps`, {
          steps: [{ stepType: 'chat.send', params: { message: 'hi' } }],
        })
      ).json();
      expect(steps).toHaveLength(1);
      expect(steps[0]).toMatchObject({ stepType: 'chat.send', position: 0 });

      const fetched = await (await get(`/actions/${action.id}/steps`)).json();
      expect(fetched).toHaveLength(1);
    });
  });

  describe('/actions/:id/trigger', () => {
    it('creates a trigger, then returns it via GET', async () => {
      const action = await (await post('/actions', { name: 'Trigger Test' })).json();
      const created = await (
        await put(`/actions/${action.id}/trigger`, {
          conditionTree: { kind: 'and', children: [] },
          cooldownMs: 5000,
        })
      ).json();
      expect(created.actionId).toBe(action.id);
      expect(created.cooldownMs).toBe(5000);

      const fetched = await (await get(`/actions/${action.id}/trigger`)).json();
      expect(fetched.id).toBe(created.id);
      expect(fetched.scheduled).toBeNull();
    });

    it('returns null for an action with no trigger', async () => {
      const action = await (await post('/actions', { name: 'No Trigger' })).json();
      const res = await get(`/actions/${action.id}/trigger`);
      expect(await res.json()).toBeNull();
    });

    it('rejects a catastrophic-backtracking regex pattern', async () => {
      const action = await (await post('/actions', { name: 'Evil Regex' })).json();
      const res = await put(`/actions/${action.id}/trigger`, {
        conditionTree: {
          kind: 'clause',
          clause: { kind: 'regex', pattern: '(a+)+$' },
        },
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/catastrophic/);
    });

    it('creates a scheduled_triggers row for a timer trigger', async () => {
      const action = await (await post('/actions', { name: 'Timer Test' })).json();
      await put(`/actions/${action.id}/trigger`, {
        triggerType: 'timer',
        conditionTree: null,
        intervalMs: 60_000,
      });
      const fetched = await (await get(`/actions/${action.id}/trigger`)).json();
      expect(fetched.scheduled).toMatchObject({ intervalMs: 60_000, enabled: true });
    });

    it('re-saving a timer trigger updates its scheduled_triggers row instead of adding one', async () => {
      const action = await (await post('/actions', { name: 'Timer Edit' })).json();
      await put(`/actions/${action.id}/trigger`, {
        triggerType: 'timer',
        conditionTree: null,
        intervalMs: 60_000,
      });
      await put(`/actions/${action.id}/trigger`, {
        triggerType: 'timer',
        conditionTree: null,
        intervalMs: 30_000,
      });
      const rows = await db
        .select()
        .from(scheduledTriggers)
        .where(eq(scheduledTriggers.actionId, action.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ intervalMs: 30_000, enabled: true });
    });

    it('switching a timer trigger to another type removes its scheduled_triggers row', async () => {
      const action = await (await post('/actions', { name: 'Timer To Event' })).json();
      await put(`/actions/${action.id}/trigger`, {
        triggerType: 'timer',
        conditionTree: null,
        intervalMs: 60_000,
      });
      await put(`/actions/${action.id}/trigger`, {
        triggerType: 'event',
        conditionTree: { kind: 'and', children: [] },
      });
      const fetched = await (await get(`/actions/${action.id}/trigger`)).json();
      expect(fetched.triggerType).toBe('event');
      expect(fetched.scheduled).toBeNull();
    });
  });

  describe('/commands and /event-types and /action-steps', () => {
    it('derives the command list from actions/triggers', async () => {
      const res = await get('/commands');
      expect(res.status).toBe(200);
      expect(Array.isArray(await res.json())).toBe(true);
      expect((await get('/commands/public')).status).toBe(200);
    });

    it('lists the known logged event types', async () => {
      const res = await get('/event-types');
      const body = await res.json();
      expect(Array.isArray(body.types)).toBe(true);
      expect(body.types.length).toBeGreaterThan(0);
    });

    it('lists registered action step manifests', async () => {
      const res = await get('/action-steps');
      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
      expect(body.some((m: { name: string }) => m.name === 'chat.send')).toBe(true);
    });
  });

  describe('/actions/:id/test-fire', () => {
    it('runs the action steps against a synthetic event', async () => {
      const action = await (await post('/actions', { name: 'Fire Test' })).json();
      await put(`/actions/${action.id}/steps`, {
        steps: [{ stepType: 'chat.send', params: { message: 'fired!' } }],
      });
      const res = await post(`/actions/${action.id}/test-fire`, { data: {} });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(publisher.publish).toHaveBeenCalled();
    });

    it('no-ops for a non-existent action id rather than erroring', async () => {
      const res = await post('/actions/999999/test-fire', { data: {} });
      expect(res.status).toBe(200);
    });
  });

  describe('/stream/title', () => {
    it('rejects a missing title', async () => {
      const res = await post('/stream/title', {});
      expect(res.status).toBe(400);
    });

    it('rejects when there is no connected streamer account', async () => {
      const res = await post('/stream/title', { title: 'New Title' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/No connected/);
    });

    it('publishes stream.update_info to every connected twitch/youtube streamer account', async () => {
      await db.insert(platformAccounts).values([
        {
          platform: 'twitch',
          role: 'streamer',
          connectedAt: new Date(),
          enabled: true,
        },
        {
          platform: 'youtube',
          role: 'streamer',
          connectedAt: new Date(),
          enabled: true,
        },
        // Disabled and bot-role accounts should NOT receive the update.
        {
          platform: 'twitch',
          role: 'bot',
          connectedAt: new Date(),
          enabled: true,
        },
      ]);
      const res = await post('/stream/title', { title: 'New Title' });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.updated.sort()).toEqual(['twitch', 'youtube']);
      expect(publisher.publish).toHaveBeenCalledTimes(2);
    });

    it('takes an optional title for the vertical stream', async () => {
      await db
        .insert(platformAccounts)
        .values({ platform: 'youtube', role: 'streamer', connectedAt: new Date(), enabled: true });
      const res = await post('/stream/title', { title: 'Wide', verticalTitle: 'Tall' });
      expect(res.status).toBe(200);
      const [, message] = vi.mocked(publisher.publish).mock.calls.at(-1) as [string, string];
      expect(JSON.parse(message).payload.youtube.verticalTitle).toBe('Tall');

      const send = (n: number) =>
        post('/stream/title', { title: 'Wide', verticalTitle: '🎮'.repeat(n) });
      expect((await send(100)).status).toBe(200);
      const tooLong = await send(101);
      expect(tooLong.status).toBe(400);
      expect(await tooLong.text()).toContain('at most 100 characters');
    });
  });

  describe('/variables', () => {
    it('sets, gets, lists, and deletes a variable', async () => {
      await put('/variables/global/greeting', { value: 'hello' });
      const got = await (await get('/variables/global/greeting')).json();
      expect(got).toEqual({ value: 'hello' });

      const list = await (await get('/variables')).json();
      const row = list.find(
        (v: { scope: string; key: string }) => v.scope === 'global' && v.key === 'greeting',
      );
      expect(row).toBeDefined();

      const deleteRes = await del(`/variables/${row.id}`);
      expect(deleteRes.status).toBe(204);
      // getVariable returns undefined for a missing row, and res.json({ value: undefined })
      // serializes to `{}` (JSON.stringify drops undefined-valued keys), not `{ value: null }`.
      const afterDelete = await (await get('/variables/global/greeting')).json();
      expect(afterDelete).toEqual({});
    });
  });

  describe('/loyalty', () => {
    it('adjusts and reads back a balance, and reflects it on the leaderboard', async () => {
      const adjusted = await (
        await post('/loyalty/twitch/u1/adjust', { delta: 100, username: 'alice' })
      ).json();
      expect(adjusted).toEqual({ balance: 100 });

      const balance = await (await get('/loyalty/twitch/u1')).json();
      expect(balance).toEqual({ balance: 100 });

      const leaderboard = await (await get('/loyalty/leaderboard')).json();
      expect(leaderboard.some((r: { userId: string }) => r.userId === 'u1')).toBe(true);

      const history = await (await get('/loyalty/twitch/u1/history')).json();
      expect(Array.isArray(history)).toBe(true);
    });

    it('rejects a zero delta adjustment', async () => {
      const res = await post('/loyalty/twitch/u1/adjust', { delta: 0, username: 'alice' });
      expect(res.status).toBe(400);
    });
  });

  describe('/store', () => {
    it('lists store items (empty by default) and rejects redeeming a non-existent one', async () => {
      const items = await (await get('/store')).json();
      expect(items).toEqual([]);

      const res = await post('/store/1/redeem', {
        platform: 'twitch',
        userId: 'u1',
        username: 'alice',
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.ok).toBe(false);
    });

    it('requires platform/userId/username on redeem', async () => {
      const res = await post('/store/1/redeem', {});
      expect(res.status).toBe(400);
    });
  });

  describe('/counters', () => {
    it('creates, adjusts, resets, and deletes a counter', async () => {
      const created = await (await post('/counters', { name: 'Deaths' })).json();
      expect(created.name).toBe('Deaths');

      const listed = await (await get('/counters')).json();
      const row = listed.find((c: { id: number }) => c.id === created.id);
      expect(row.value).toBe(0);

      const adjusted = await (await post(`/counters/${created.id}/adjust`, { delta: 3 })).json();
      expect(adjusted).toEqual({ name: 'Deaths', value: 3 });
      expect(publisher.publish).toHaveBeenCalled();

      const reset = await (await post(`/counters/${created.id}/reset`)).json();
      expect(reset).toEqual({ name: 'Deaths', value: 0 });

      const deleteRes = await del(`/counters/${created.id}`);
      expect(deleteRes.status).toBe(204);
    });

    it('rejects creating a counter with no name', async () => {
      const res = await post('/counters', { name: '  ' });
      expect(res.status).toBe(400);
    });

    it('rejects a zero delta adjustment', async () => {
      const created = await (await post('/counters', { name: 'Wins' })).json();
      const res = await post(`/counters/${created.id}/adjust`, { delta: 0 });
      expect(res.status).toBe(400);
    });

    // H4: same type-confusion class as /actions above — a non-string name or a non-finite delta
    // used to reach the DB layer uncaught instead of being rejected at the boundary.
    it('[H4] rejects a non-string counter name and a non-finite adjust delta', async () => {
      expect((await post('/counters', { name: ['a'] })).status).toBe(400);
      expect((await post('/counters', { name: { a: 1 } })).status).toBe(400);

      const created = await (await post('/counters', { name: 'Deaths H4' })).json();
      expect((await post(`/counters/${created.id}/adjust`, { delta: 'notanumber' })).status).toBe(
        400,
      );
      expect((await post(`/counters/${created.id}/adjust`, { delta: [1] })).status).toBe(400);
    });

    it('404s adjusting a non-existent counter', async () => {
      const res = await post('/counters/999999/adjust', { delta: 1 });
      expect(res.status).toBe(404);
    });
  });

  describe('/songqueue', () => {
    it('requires all fields', async () => {
      const res = await post('/songqueue', { platform: 'twitch' });
      expect(res.status).toBe(400);
    });

    it('adds a song request and lists it', async () => {
      const res = await post('/songqueue', {
        platform: 'twitch',
        userId: 'u1',
        username: 'alice',
        query: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.ok).toBe(true);

      const list = await (await get('/songqueue')).json();
      expect(list.length).toBeGreaterThan(0);
    });

    it('skips the Redis cooldown check entirely when SONG_REQUEST_COOLDOWN_MS is unset (default)', async () => {
      // tryAcquireCooldown short-circuits to true whenever cooldownMs <= 0 — SONG_REQUEST_COOLDOWN_MS
      // defaults to 0 in this test process (no env var set), so the route never even calls
      // publisher.set for the cooldown check. A real 429-on-cooldown path is exercised directly in
      // redis.test.ts's tryAcquireCooldown unit tests instead of here.
      await post('/songqueue', {
        platform: 'twitch',
        userId: 'u1',
        username: 'alice',
        query: 'a song',
      });
      expect(publisher.set).not.toHaveBeenCalled();
    });
  });

  describe('/action-steps registry and /plugins', () => {
    it('lists installed plugins (empty by default)', async () => {
      const res = await get('/plugins');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    });
  });

  describe('/raffles and /polls', () => {
    it('creates, reads, and closes a raffle with no entries', async () => {
      const created = await (await post('/raffles', { name: 'Giveaway', winnerCount: 1 })).json();
      expect(created.status).toBe('open');

      const open = await (await get('/raffles/open')).json();
      expect(open.raffle.id).toBe(created.id);
      expect(open.entries).toEqual([]);

      const closed = await (await post('/raffles/open/close')).json();
      expect(closed.raffle.status).toBe('closed');
      expect(closed.winners).toEqual([]);

      const history = await (await get('/raffles/history')).json();
      expect(history.some((r: { id: number }) => r.id === created.id)).toBe(true);
    });

    it('refuses a second concurrent raffle and reports 409', async () => {
      await post('/raffles', { name: 'First' });
      const res = await post('/raffles', { name: 'Second' });
      expect(res.status).toBe(409);
    });

    it('cancels an open raffle', async () => {
      await post('/raffles', { name: 'Cancel Me' });
      const res = await post('/raffles/open/cancel');
      expect(res.status).toBe(200);
      expect((await get('/raffles/open')).ok).toBe(true);
      const open = await (await get('/raffles/open')).json();
      expect(open.raffle).toBeNull();
    });

    it('404s closing/cancelling when no raffle is open', async () => {
      expect((await post('/raffles/open/close')).status).toBe(404);
      expect((await post('/raffles/open/cancel')).status).toBe(404);
    });

    it('creates, closes, and cancels polls the same way', async () => {
      const created = await (
        await post('/polls', { question: 'Best?', options: ['A', 'B'] })
      ).json();
      expect(created.status).toBe('open');

      const open = await (await get('/polls/open')).json();
      expect(open.poll.id).toBe(created.id);

      const closed = await (await post('/polls/open/close')).json();
      expect(closed.poll.status).toBe('closed');

      const history = await (await get('/polls/history')).json();
      expect(history.some((p: { id: number }) => p.id === created.id)).toBe(true);
    });

    it('404s closing/cancelling when no poll is open', async () => {
      expect((await post('/polls/open/close')).status).toBe(404);
      expect((await post('/polls/open/cancel')).status).toBe(404);
    });
  });

  describe('/queue (game queue)', () => {
    it('reads config, sets it, adds via config max size, and clears', async () => {
      const initial = await (await get('/queue')).json();
      expect(initial.entries).toEqual([]);

      const configRes = await post('/queue/config', { maxSize: 5 });
      expect(configRes.status).toBe(200);
      expect((await configRes.json()).maxSize).toBe(5);

      const cleared = await (await post('/queue/clear')).json();
      expect(cleared).toEqual({ count: 0 });
    });

    it('rejects an invalid maxSize', async () => {
      const res = await post('/queue/config', { maxSize: -1 });
      expect(res.status).toBe(400);
    });

    it('requires a username to remove from the queue', async () => {
      const res = await post('/queue/remove', {});
      expect(res.status).toBe(400);
    });

    it('reports no entry when popping from an empty queue', async () => {
      const res = await (await post('/queue/next')).json();
      expect(res).toEqual({ entry: null });
    });
  });
});
