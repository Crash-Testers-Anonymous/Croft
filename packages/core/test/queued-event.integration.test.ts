/** A queued run acts on the real event, and nothing of it is left or shown (STREAM-79). Real Postgres. */
import { actionQueues, actionRuns, actionSteps, actions } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { RunStore } from '../src/engine/runs.js';
import { runActionById, runQueued } from '../src/executor.js';
import { registerActionStep } from '../src/plugins/registry.js';

let t: TestDatabase;
let runs: RunStore;
let seen: unknown[] = [];
let fails = false;

const event: StreamEvent = {
  id: 'e1',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: 'chat.message',
  source: { userId: '42', username: 'viewer_one', displayName: 'Viewer One' },
  data: {
    key: 'a field that history hides',
    text: 'long '.repeat(400),
    list: Array.from({ length: 150 }, (_, i) => i),
  },
};

beforeAll(async () => {
  t = await startTestDatabase();
  registerActionStep(
    { name: 'test.seen', type: 'action-step', version: '1', entry: 'test' },
    {
      type: 'test.seen',
      schema: {},
      execute: async (context) => {
        seen.push(context.event);
        return fails ? { ok: false, error: 'no' } : { ok: true };
      },
    },
  );
}, 60_000);
afterAll(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
  seen = [];
  fails = false;
  runs = new RunStore(t.db);
  await t.db.insert(actions).values({ name: 'Alert', enabled: true });
  await t.db
    .insert(actionSteps)
    .values({ actionId: 1, position: 0, stepType: 'test.seen', params: {} });
  await t.db.insert(actionQueues).values({ actionId: 1, queue: 'alerts' });
});

const deps = () => ({ db: t.db, publisher: {} as Redis, runs });
const stored = async () => (await t.db.select().from(actionRuns))[0];

it.each([false, true])('runs on the whole event and deletes it (fails: %s)', async (failing) => {
  fails = failing;
  await runActionById(1, event, deps());
  expect((await stored()).liveEvent).toEqual(event); // waiting, also across a restart
  // Logging is off: history and its API say nothing about the viewer, not even while it waits.
  for (const shown of [await runs.list({}), await runs.get(1)]) {
    expect(JSON.stringify(shown)).not.toMatch(/viewer_one|long|liveEvent/);
  }

  runs.startQueueWorker((row) => runQueued(row, deps()));
  runs.kick('alerts');
  await vi.waitFor(async () => expect((await stored()).status).toBe(failing ? 'failed' : 'ok'));
  runs.stop();
  expect(seen).toEqual([event]);
  expect(JSON.stringify(await stored())).not.toMatch(/viewer_one|long/);
});

it('deletes it too when a restart cuts the run off or it waited too long', async () => {
  await runActionById(1, event, deps());
  await t.db.update(actionRuns).set({ status: 'running' });
  await runs.recover();
  expect(await stored()).toMatchObject({ status: 'interrupted', liveEvent: null });
  await t.db.update(actionRuns).set({ status: 'queued', liveEvent: { ...event } });
  await runs.recover(Date.now() + 3_600_000);
  expect(await stored()).toMatchObject({ status: 'skipped', liveEvent: null });
});
