import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runAction, startAction } from '../executor.js';
import { registerFlowSteps } from '../plugins/builtin/flow.js';
import { registerActionStep } from '../plugins/registry.js';
import * as repo from '../repo.js';
import { pointMovingStep } from '../routes/runs.js';
import type { RunStore, TraceEntry } from './runs.js';

const event: StreamEvent = {
  id: 'e',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: 'chat.command',
  source: { userId: 'u', username: 'u', displayName: 'U' },
  data: {},
};
const said: string[] = [];

beforeAll(() => {
  const publisher = {} as Redis;
  registerFlowSteps({ db: {} as Database, publisher, wsBroadcast: () => undefined });
  registerActionStep(
    { name: 'test.say', type: 'action-step', version: '1', entry: 'test' },
    {
      type: 'test.say',
      schema: {},
      execute: async (_c, p) => {
        said.push(String(p.text));
        return { ok: true };
      },
    },
  );
});

afterEach(() => {
  said.length = 0;
  vi.restoreAllMocks();
});

const say = (text: string) => ({ stepType: 'test.say', params: { text } });
const call = (actionId: number) => ({ stepType: 'action.run', params: { actionId } });

/** Actions live in a map; the fake db returns whichever one was asked for last. */
function world(
  actions: Record<number, { enabled?: boolean; steps: unknown[] }>,
  queues: Record<number, string> = {},
) {
  let wanted = 0;
  vi.spyOn(repo, 'loadActionSteps').mockImplementation(async (_db, id) => {
    return (actions[id]?.steps ?? []) as never;
  });
  const order: number[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            wanted = order.shift() ?? wanted;
            const a = actions[wanted];
            return a ? [{ id: wanted, name: `a${wanted}`, enabled: a.enabled ?? true }] : [];
          },
        }),
      }),
    }),
  } as unknown as Database;
  const finished: { ok: boolean; steps: TraceEntry[] }[] = [];
  const enqueued: { actionId: number; queue: string; chain?: number[] }[] = [];
  const runs = {
    queueFor: async (id: number) => queues[id] ?? null,
    begin: async () => 1,
    finish: async (_id: number, ok: boolean, steps: TraceEntry[]) => {
      finished.push({ ok, steps });
    },
    enqueue: async (run: { actionId: number; chain?: number[] }, queue: string) => {
      enqueued.push({ actionId: run.actionId, queue, chain: run.chain });
      return true;
    },
  } as unknown as RunStore;
  const run = (id: number) => {
    return runAction({ id, name: `a${id}`, steps: actions[id].steps as never }, event, {
      db,
      publisher: {} as Redis,
      runs,
    });
  };
  return { run, order, finished, enqueued, db, runs };
}

describe('action.run', () => {
  it('runs the called action in place, then carries on', async () => {
    const w = world({ 1: { steps: [say('a'), call(2), say('c')] }, 2: { steps: [say('b')] } });
    w.order.push(2);
    expect(await w.run(1)).toEqual({ ok: true, ranSteps: 3 });
    expect(said).toEqual(['a', 'b', 'c']);
    expect(w.finished[0].steps.map((s) => [s.stepType, s.level])).toEqual([
      ['test.say', 0],
      ['action.run', 0],
      ['test.say', 1],
      ['test.say', 0],
    ]);
  });

  it('refuses a loop', async () => {
    const w = world({ 1: { steps: [call(2), say('never')] }, 2: { steps: [say('b'), call(1)] } });
    w.order.push(2);
    expect(await w.run(1)).toMatchObject({ ok: false });
    expect(said).toEqual(['b']);
    expect(w.finished[0].steps.at(-1)?.error).toMatch(/loop/);
  });

  it('stops five levels down', async () => {
    const actions = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [i + 1, { steps: [say(`${i + 1}`), call(i + 2)] }]),
    );
    const w = world(actions);
    w.order.push(2, 3, 4, 5, 6);
    expect(await w.run(1)).toMatchObject({ ok: false });
    expect(said).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('skips a turned-off action and fails on a missing one', async () => {
    const off = world({
      1: { steps: [call(2), say('on')] },
      2: { enabled: false, steps: [say('x')] },
    });
    off.order.push(2);
    expect(await off.run(1)).toMatchObject({ ok: true });
    expect(said).toEqual(['on']);
    const gone = world({ 1: { steps: [call(9)] } });
    gone.order.push(9);
    expect(await gone.run(1)).toMatchObject({ ok: false });
  });

  it('hands a queued action to its queue, keeping the chain for loop protection', async () => {
    const w = world(
      { 1: { steps: [call(2), say('after')] }, 2: { steps: [say('b')] } },
      { 2: 'q' },
    );
    w.order.push(2);
    await w.run(1);
    expect(said).toEqual(['after']);
    expect(w.enqueued).toEqual([{ actionId: 2, queue: 'q', chain: [1] }]);
  });
});

describe('startAction', () => {
  it('queues an action that has a queue instead of running it', async () => {
    const w = world({ 1: { steps: [say('a')] } }, { 1: 'alerts' });
    const ran = await startAction({ id: 1, name: 'a1', steps: [say('a')] as never }, event, {
      db: w.db,
      publisher: {} as Redis,
      runs: w.runs,
    });
    expect(ran).toBe(false);
    expect(said).toEqual([]);
    expect(w.enqueued).toHaveLength(1);
  });
});

describe('random', () => {
  const random = {
    stepType: 'random',
    params: {
      branches: [
        { weight: 1, steps: [say('low')] },
        { weight: 9, label: 'big', steps: [say('high'), { stepType: 'conditional' }] },
      ],
    },
  };

  it('runs only the picked branch', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const w = world({ 1: { steps: [random, say('after')] } });
    await w.run(1);
    expect(said).toEqual(['high', 'after']);
    expect(w.finished[0].steps[0].note).toBe('picked big');
  });
});

describe('re-run guard', () => {
  it('finds a point-moving step through branches and calls, without looping', async () => {
    const steps: Record<number, unknown[]> = {
      1: [{ stepType: 'random', params: { branches: [{ steps: [call(2)] }] } }],
      2: [call(1), { stepType: 'points.give', params: {} }],
      3: [call(3), say('x')],
    };
    const load = async (id: number) => (steps[id] ?? []) as never;
    expect(await pointMovingStep(load, 1)).toBe('points.give');
    expect(await pointMovingStep(load, 3)).toBeNull();
  });
});
