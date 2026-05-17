/**
 * The action engine: event arrives → trigger matching (condition tree +
 * cooldown) → action-step chain execution via the Phase 13 plugin registry.
 */
import type { Database } from '@streamtool/db';
import { actions as actionsTable } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { type ConditionNode, evaluateConditionTree } from './conditions.js';
import { actionStepRegistry } from './plugins/registry.js';
import { publishEvent } from './redis.js';
import type { LoadedAction } from './repo.js';
import * as repo from './repo.js';

export interface ExecutorDeps {
  db: Database;
  publisher: Redis;
}

function buildContext(deps: ExecutorDeps, event: StreamEvent): ActionStepContext {
  return {
    event,
    getVariable: (scope, key, userId) => repo.getVariable(deps.db, scope, key, userId),
    setVariable: (scope, key, value, userId) =>
      repo.setVariable(deps.db, scope, key, value, userId),
    emit: (partial) => publishEvent(deps.publisher, partial),
    log: (message) => console.log(`[core:action] ${message}`),
  };
}

/** Runs one action's ordered steps sequentially against a triggering event. Stops early if a step fails. */
export async function runAction(
  action: LoadedAction,
  event: StreamEvent,
  deps: ExecutorDeps,
): Promise<{ ok: boolean; ranSteps: number }> {
  const context = buildContext(deps, event);
  let ranSteps = 0;
  for (const step of action.steps) {
    const impl = actionStepRegistry.get(step.stepType);
    if (!impl) {
      context.log(`unknown action step type "${step.stepType}" (action ${action.id}) — skipping`);
      continue;
    }
    const result = await impl.execute(context, step.params ?? {});
    ranSteps++;
    if (!result.ok) {
      context.log(`step "${step.stepType}" failed on action ${action.id}: ${result.error}`);
      return { ok: false, ranSteps };
    }
    // `conditional` steps short-circuit the rest of the chain when they don't match.
    if (
      step.stepType === 'conditional' &&
      result.output &&
      (result.output as { matched?: boolean }).matched === false
    ) {
      break;
    }
  }
  return { ok: true, ranSteps };
}

/** Runs an action by id, loading its steps fresh — used by scheduled triggers and the REST test-fire endpoint. */
export async function runActionById(
  actionId: number,
  event: StreamEvent,
  deps: ExecutorDeps,
): Promise<void> {
  const [action] = await deps.db
    .select()
    .from(actionsTable)
    .where(eq(actionsTable.id, actionId))
    .limit(1);
  if (!action) return;
  const steps = await repo.loadActionSteps(deps.db, actionId);
  await runAction(
    { id: action.id, name: action.name, trigger: undefined as never, steps },
    event,
    deps,
  );
}

/** Evaluates every enabled event-trigger action against an inbound StreamEvent and runs the matches. */
export async function handleInboundEvent(
  event: StreamEvent,
  loadedActions: LoadedAction[],
  deps: ExecutorDeps,
): Promise<void> {
  for (const action of loadedActions) {
    const { trigger } = action;
    const conditionTree = trigger.conditionTree as unknown as ConditionNode | undefined;
    const matched = await evaluateConditionTree(conditionTree, {
      event,
      getVariable: (scope, key, userId) => repo.getVariable(deps.db, scope, key, userId),
    });
    if (!matched) continue;

    const cooldownScope = trigger.cooldownScope === 'per-user' ? 'per-user' : 'global';
    const onCooldown = await repo.isOnCooldown(
      deps.db,
      trigger.id,
      cooldownScope,
      event.source.userId,
      trigger.cooldownMs,
    );
    if (onCooldown) continue;

    await repo.markCooldown(deps.db, trigger.id, cooldownScope, event.source.userId);
    await runAction(action, event, deps);
  }
}
