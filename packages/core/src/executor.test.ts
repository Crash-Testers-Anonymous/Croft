import type { Database } from '@streamtool/db';
import type {
  ActionStep,
  ActionStepContext,
  ActionStepResult,
  StreamEvent,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAction, runActionById } from './executor.js';
import { actionStepRegistry, registerActionStep } from './plugins/registry.js';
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

function fakeDeps(): { db: Database; publisher: Redis } {
  return { db: {} as Database, publisher: {} as Redis };
}

/** Registers a one-off test step type under a unique name, so tests don't collide with each other
 * or with the "already registered" guard in PluginRegistry.register. */
let stepCounter = 0;
function registerStep(
  execute: (
    context: ActionStepContext,
    params: Record<string, unknown>,
  ) => Promise<ActionStepResult>,
  name = `test.step.${stepCounter++}`,
): string {
  const step: ActionStep = { type: name, schema: {}, execute };
  registerActionStep({ name, type: 'action-step', version: '1.0.0', entry: 'index.js' }, step);
  return name;
}

describe('runAction', () => {
  it('executes a linked chain of steps in order', async () => {
    const order: string[] = [];
    const stepA = registerStep(async () => {
      order.push('a');
      return { ok: true };
    });
    const stepB = registerStep(async () => {
      order.push('b');
      return { ok: true };
    });
    const stepC = registerStep(async () => {
      order.push('c');
      return { ok: true };
    });

    const result = await runAction(
      {
        id: 1,
        name: 'chain',
        steps: [
          { stepType: stepA, params: {} },
          { stepType: stepB, params: {} },
          { stepType: stepC, params: {} },
        ] as never,
      },
      makeEvent(),
      fakeDeps(),
    );

    expect(order).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({ ok: true, ranSteps: 3 });
  });

  it('stops the chain at the first failing step and does not run later steps', async () => {
    const order: string[] = [];
    const stepA = registerStep(async () => {
      order.push('a');
      return { ok: true };
    });
    const stepFail = registerStep(async () => {
      order.push('fail');
      return { ok: false, error: 'boom' };
    });
    const stepC = registerStep(async () => {
      order.push('c');
      return { ok: true };
    });

    const result = await runAction(
      {
        id: 2,
        name: 'chain-with-failure',
        steps: [
          { stepType: stepA, params: {} },
          { stepType: stepFail, params: {} },
          { stepType: stepC, params: {} },
        ] as never,
      },
      makeEvent(),
      fakeDeps(),
    );

    expect(order).toEqual(['a', 'fail']);
    expect(result).toEqual({ ok: false, ranSteps: 2 });
  });

  it('short-circuits the rest of the chain when a conditional step does not match', async () => {
    const order: string[] = [];
    const stepAfterConditional = registerStep(async () => {
      order.push('after');
      return { ok: true };
    });

    const result = await runAction(
      {
        id: 3,
        name: 'conditional-chain',
        steps: [
          { stepType: 'conditional', params: {} },
          { stepType: stepAfterConditional, params: {} },
        ] as never,
      },
      makeEvent(),
      fakeDeps(),
    );

    // 'conditional' has no registered impl in this test (builtin.ts is never imported), so this
    // documents the "unknown step type" path — the interesting case (matched: false breaking the
    // chain) is exercised below with a registered stand-in.
    expect(order).toEqual(['after']);
    expect(result.ok).toBe(true);

    // 'conditional' is checked by literal string in executor.ts (same as 'points.redeem' above),
    // so exercising the actual short-circuit requires registering under that exact name.
    if (!actionStepRegistry.has('conditional')) {
      registerActionStep(
        { name: 'conditional', type: 'action-step', version: '1.0.0', entry: 'index.js' },
        {
          type: 'conditional',
          schema: {},
          execute: async () => ({ ok: true, output: { matched: false } }),
        },
      );
    }
    const conditionalStep = 'conditional';
    const order2: string[] = [];
    const stepAfter2 = registerStep(async () => {
      order2.push('after2');
      return { ok: true };
    });
    const result2 = await runAction(
      {
        id: 4,
        name: 'conditional-chain-2',
        steps: [
          { stepType: conditionalStep, params: {} },
          { stepType: stepAfter2, params: {} },
        ] as never,
      },
      makeEvent(),
      fakeDeps(),
    );
    expect(order2).toEqual([]);
    expect(result2).toEqual({ ok: true, ranSteps: 1 });
  });

  it('skips unknown step types without running them or failing the chain', async () => {
    const order: string[] = [];
    const known = registerStep(async () => {
      order.push('known');
      return { ok: true };
    });

    const result = await runAction(
      {
        id: 5,
        name: 'unknown-step',
        steps: [
          { stepType: 'totally.unknown.step.type', params: {} },
          { stepType: known, params: {} },
        ] as never,
      },
      makeEvent(),
      fakeDeps(),
    );

    expect(order).toEqual(['known']);
    expect(result).toEqual({ ok: true, ranSteps: 1 });
  });
});

describe('runActionById recursive/self-referencing linked actions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A fake Database whose select().from().where().limit() chain always resolves to the same
   * single-row action, regardless of the query — sufficient for a self-referencing action, which
   * only ever looks itself up. */
  function fakeSelfDb(actionRow: { id: number; name: string }): Database {
    const builder = {
      select: () => builder,
      from: () => builder,
      where: () => builder,
      limit: async () => [actionRow],
    };
    return builder as unknown as Database;
  }

  it('a self-referencing points.redeem chain is bounded by MAX_ACTION_CHAIN_DEPTH, not infinite', async () => {
    const SELF_ACTION_ID = 42;
    let executions = 0;
    // 'points.redeem' is checked by literal string in executor.ts, so the stand-in must use that
    // exact stepType to exercise the chaining path.
    const step: ActionStep = {
      type: 'points.redeem',
      schema: {},
      execute: async () => {
        executions++;
        return { ok: true, output: { linkedActionId: SELF_ACTION_ID } };
      },
    };
    // Only register once — re-running this test (or another test registering the same name)
    // would otherwise hit PluginRegistry's "already registered" guard.
    if (!actionStepRegistry.has('points.redeem')) {
      registerActionStep(
        { name: 'points.redeem', type: 'action-step', version: '1.0.0', entry: 'index.js' },
        step,
      );
    }

    vi.spyOn(repo, 'loadActionSteps').mockResolvedValue([
      { id: 1, actionId: SELF_ACTION_ID, position: 0, stepType: 'points.redeem', params: {} },
    ] as never);

    const deps = {
      db: fakeSelfDb({ id: SELF_ACTION_ID, name: 'self-redeem' }),
      publisher: {} as Redis,
    };

    await runActionById(SELF_ACTION_ID, makeEvent(), deps);

    // depths 0..5 inclusive execute the step (6 runs); depth 5 fails the `< MAX_ACTION_CHAIN_DEPTH`
    // check and does not recurse further. This documents the current guard — if it ever regresses
    // to no guard at all, this test will hang and time out instead of silently passing.
    expect(executions).toBe(6);
  });

  it('redeem.command (the !redeem chat command) chains a linked action the same way points.redeem does', async () => {
    const LINKED_ACTION_ID = 43;
    let linkedRan = false;
    const redeemStep: ActionStep = {
      type: 'redeem.command',
      schema: {},
      execute: async () => ({ ok: true, output: { linkedActionId: LINKED_ACTION_ID } }),
    };
    if (!actionStepRegistry.has('redeem.command')) {
      registerActionStep(
        { name: 'redeem.command', type: 'action-step', version: '1.0.0', entry: 'index.js' },
        redeemStep,
      );
    }
    const linkedName = registerStep(async () => {
      linkedRan = true;
      return { ok: true };
    });

    vi.spyOn(repo, 'loadActionSteps').mockResolvedValue([
      { id: 1, actionId: LINKED_ACTION_ID, position: 0, stepType: linkedName, params: {} },
    ] as never);

    const deps = {
      db: fakeSelfDb({ id: 100, name: 'trigger-redeem' }),
      publisher: {} as Redis,
    };

    await runAction(
      {
        id: 100,
        name: 'trigger-redeem',
        steps: [{ stepType: 'redeem.command', params: {} }] as never,
      },
      makeEvent(),
      deps,
    );

    expect(linkedRan).toBe(true);
  });
});
