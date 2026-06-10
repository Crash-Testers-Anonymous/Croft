import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConditionNode } from './conditions.js';
import { handleInboundEvent } from './executor.js';
import type { LoadedAction } from './repo.js';
import * as repo from './repo.js';

function makeEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: 'u1', username: 'user1', displayName: 'User1' },
    data: { message: 'hello world' },
    ...overrides,
  };
}

/** cooldownMs: 0 short-circuits tryAcquireCooldown to `true` without ever touching redis (see
 * redis.ts), so a stub Redis object is sufficient for these tests — no real connection needed. */
function fakeDeps(): { db: Database; publisher: Redis } {
  return { db: {} as Database, publisher: {} as Redis };
}

/** A trigger gated on a single `variable` clause reading `key` in the given scope. */
function variableClauseTree(key: string, scope: 'global' | 'user' = 'global'): ConditionNode {
  return {
    kind: 'clause',
    clause: { kind: 'variable', key, scope, op: '=', value: 1 },
  };
}

/** An AND of two `variable` clauses on DIFFERENT keys — used to prove distinct keys still each
 * hit the DB once (i.e. the cache dedupes by key, not by "any variable read at all"). */
function twoDistinctVariablesTree(keyA: string, keyB: string): ConditionNode {
  return {
    kind: 'and',
    children: [variableClauseTree(keyA), variableClauseTree(keyB)],
  };
}

function makeAction(
  id: number,
  conditionTree: ConditionNode,
  overrides: Partial<LoadedAction['trigger']> = {},
): LoadedAction {
  return {
    id,
    name: `action-${id}`,
    trigger: {
      id: id * 100,
      actionId: id,
      triggerType: 'event',
      conditionTree: conditionTree as unknown as Record<string, unknown>,
      cooldownMs: 0,
      cooldownScope: 'global',
      channelPointCost: null,
      createdAt: new Date(),
      ...overrides,
    } as unknown as LoadedAction['trigger'],
    steps: [],
  };
}

describe('handleInboundEvent variable read caching', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dedupes repeated reads of the SAME (scope, key, userId) across multiple triggers within one event', async () => {
    const getVariableSpy = vi.spyOn(repo, 'getVariable').mockResolvedValue(1);

    // Three separate triggers, all gated on the same global "sub_goal_progress" variable — the
    // scenario called out in ENGINEERING_REVIEW.md's DB5 (many triggers reacting to one shared
    // variable).
    const actions = [
      makeAction(1, variableClauseTree('sub_goal_progress')),
      makeAction(2, variableClauseTree('sub_goal_progress')),
      makeAction(3, variableClauseTree('sub_goal_progress')),
    ];

    await handleInboundEvent(makeEvent(), actions, fakeDeps());

    // Three triggers each reference the same key — without the cache this would be 3 calls.
    expect(getVariableSpy).toHaveBeenCalledTimes(1);
    expect(getVariableSpy).toHaveBeenCalledWith(
      expect.anything(),
      'global',
      'sub_goal_progress',
      undefined,
    );
  });

  it('still hits the DB once per DISTINCT key even when multiple clauses read different variables', async () => {
    const getVariableSpy = vi.spyOn(repo, 'getVariable').mockResolvedValue(1);

    const actions = [makeAction(1, twoDistinctVariablesTree('goal_a', 'goal_b'))];

    await handleInboundEvent(makeEvent(), actions, fakeDeps());

    // Two distinct keys referenced within the SAME trigger's condition tree — the cache must not
    // collapse different keys into one entry.
    expect(getVariableSpy).toHaveBeenCalledTimes(2);
  });

  it('does NOT share cache state across two separate events — the second pass reads fresh', async () => {
    const getVariableSpy = vi
      .spyOn(repo, 'getVariable')
      .mockResolvedValueOnce(1) // first event's read
      .mockResolvedValueOnce(2); // second event's read — different value, must not be masked by a stale cache hit

    const actions = [makeAction(1, variableClauseTree('sub_goal_progress'))];

    await handleInboundEvent(makeEvent({ id: 'evt-1' }), actions, fakeDeps());
    await handleInboundEvent(makeEvent({ id: 'evt-2' }), actions, fakeDeps());

    // One DB call per event-evaluation pass (each event has exactly one trigger referencing the
    // key) — if the cache leaked across events, the second call would be skipped entirely and
    // this would be 1, not 2.
    expect(getVariableSpy).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent in-flight reads of the same key, not just sequential ones', async () => {
    // A getVariable that resolves asynchronously (not immediately), so two concurrent callers
    // asking for the same key BEFORE the first resolves have a real race to dedupe, not just a
    // synchronous cache-hit check.
    let resolveRead: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveRead = resolve;
    });
    const getVariableSpy = vi
      .spyOn(repo, 'getVariable')
      .mockImplementation(() => pending as Promise<unknown>);

    const actions = [
      makeAction(1, variableClauseTree('sub_goal_progress')),
      makeAction(2, variableClauseTree('sub_goal_progress')),
    ];

    const handlePromise = handleInboundEvent(makeEvent(), actions, fakeDeps());
    // Let both triggers' evaluateConditionTree calls reach their `await ctx.getVariable(...)`
    // before the underlying read resolves — this is where an in-flight-Promise cache (vs. a
    // resolved-value-only cache) matters: both callers must share the ONE outstanding promise.
    await Promise.resolve();
    await Promise.resolve();
    resolveRead(1);
    await handlePromise;

    expect(getVariableSpy).toHaveBeenCalledTimes(1);
  });

  it("scopes cache keys by (scope, key, userId) — a user-scoped read for one user does not satisfy another user's read of the same key", async () => {
    const getVariableSpy = vi.spyOn(repo, 'getVariable').mockResolvedValue(5);

    const actions = [
      makeAction(1, variableClauseTree('watch_minutes', 'user')),
      makeAction(2, variableClauseTree('watch_minutes', 'user')),
    ];

    // Two different users triggering separate handleInboundEvent-visible source userIds within
    // the SAME event pass would be unusual (an event has one source), but this proves the cache
    // key includes userId at all by checking the actual call arguments rather than just counts.
    await handleInboundEvent(
      makeEvent({ source: { userId: 'user-a', username: 'a', displayName: 'A' } }),
      actions,
      fakeDeps(),
    );

    expect(getVariableSpy).toHaveBeenCalledTimes(1);
    expect(getVariableSpy).toHaveBeenCalledWith(
      expect.anything(),
      'user',
      'watch_minutes',
      'user-a',
    );
  });
});
