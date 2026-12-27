/**
 * The action engine: event arrives → trigger matching (condition tree +
 * cooldown) → action-step chain execution via the Phase 13 plugin registry.
 */
import type { Database } from '@streamtool/db';
import { actions as actionsTable } from '@streamtool/db';
import {
  type ActionStepContext,
  createLogger,
  recordActionStepFailure,
  type StreamEvent,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { type ConditionNode, evaluateConditionTree } from './conditions.js';
import { triggerAcceptsEvent } from './first-message.js';
import { actionStepRegistry } from './plugins/registry.js';
import { publishEvent, tryAcquireCooldown } from './redis.js';
import type { LoadedAction } from './repo.js';
import * as repo from './repo.js';
import { VariableReadCache } from './variable-cache.js';

const log = createLogger('core').child({ module: 'action' });

export interface ExecutorDeps {
  db: Database;
  publisher: Redis;
}

/** What runAction actually needs — deliberately NOT LoadedAction, which also carries a `trigger`
 * that only exists for actions reached through event-trigger matching. Actions run "by id" (the
 * WS DoAction request, the REST test-fire endpoint, scheduled triggers, points.redeem's linked
 * action) have no trigger context, so making it optional-but-typed-as-required and papering over
 * that with `undefined as never` was a type hole waiting to become a null deref. */
type RunnableAction = Pick<LoadedAction, 'id' | 'name' | 'steps'>;

/** Runaway-chain backstop for points.redeem's linked-action firing (see runAction below) — a
 * redemption item linked to an action that (directly or transitively) redeems itself would
 * otherwise recurse forever. */
const MAX_ACTION_CHAIN_DEPTH = 5;

function buildContext(
  deps: ExecutorDeps,
  event: StreamEvent,
  actionId?: number,
): ActionStepContext {
  return {
    event,
    // Deliberately NOT run through variable-cache.ts's VariableReadCache — this context backs an
    // action's own step chain (variable.get / variable.set / etc.), where a `variable.set` step
    // must be visible to a LATER `variable.get` step in the same chain. The cache only wraps the
    // trigger-matching `getVariable` in handleInboundEvent below, where all reads happen before
    // any action step (and therefore any write) has run.
    getVariable: (scope, key, userId) => repo.getVariable(deps.db, scope, key, userId),
    setVariable: (scope, key, value, userId) =>
      repo.setVariable(deps.db, scope, key, value, userId),
    emit: (partial) => publishEvent(deps.publisher, partial),
    // `ActionStepContext.log` is a plugin-facing contract (built-in and third-party action steps
    // both call `context.log(message)`) — kept as a plain string-in callback so no plugin author
    // needs to know about the structured logger, but routed through it internally so action-step
    // log lines get the same JSON schema (and eventId/actionId correlation) as everything else.
    log: (message) => log.info(message, { eventId: event.id, actionId }),
  };
}

/** Runs one action's ordered steps sequentially against a triggering event. Stops early if a step fails. */
export async function runAction(
  action: RunnableAction,
  event: StreamEvent,
  deps: ExecutorDeps,
  chainDepth = 0,
): Promise<{ ok: boolean; ranSteps: number }> {
  const context = buildContext(deps, event, action.id);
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
      recordActionStepFailure(step.stepType);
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
    // points.redeem (dashboard-driven redemptions) and redeem.command (the !redeem chat command,
    // which wraps the same repo.redeemStoreItem) both report a linkedActionId when the redeemed
    // item's fulfillment type is 'action_trigger' (see plugins/builtin.ts) — this is the executor
    // side of actually running it, which neither step can do itself (they only have
    // ActionStepContext, not ExecutorDeps/runActionById).
    if (
      (step.stepType === 'points.redeem' || step.stepType === 'redeem.command') &&
      chainDepth < MAX_ACTION_CHAIN_DEPTH
    ) {
      const linkedActionId = (result.output as { linkedActionId?: unknown } | undefined)
        ?.linkedActionId;
      if (typeof linkedActionId === 'number') {
        await runActionById(linkedActionId, event, deps, chainDepth + 1);
      }
    }
  }
  return { ok: true, ranSteps };
}

/** Runs an action by id, loading its steps fresh — used by scheduled triggers, the WS DoAction
 * request, the REST test-fire endpoint, and points.redeem's linked-action chaining. */
export async function runActionById(
  actionId: number,
  event: StreamEvent,
  deps: ExecutorDeps,
  chainDepth = 0,
): Promise<void> {
  const [action] = await deps.db
    .select()
    .from(actionsTable)
    .where(eq(actionsTable.id, actionId))
    .limit(1);
  if (!action) return;
  const steps = await repo.loadActionSteps(deps.db, actionId);
  await runAction({ id: action.id, name: action.name, steps }, event, deps, chainDepth);
}

/** Evaluates every enabled event-trigger action against an inbound StreamEvent and runs the matches.
 *
 * `variableCache` (see variable-cache.ts) is scoped to exactly this one call: it's constructed
 * fresh below and never escapes this function, so a variable read for THIS event's trigger
 * evaluations is deduped across however many triggers reference the same (scope, key, userId),
 * but a later, separate `handleInboundEvent` call for the NEXT event always starts with an empty
 * cache and reads fresh from Postgres — see variable-cache.ts's top comment for why that scope
 * (and not a cross-event TTL cache) is the safe choice here. */
export async function handleInboundEvent(
  event: StreamEvent,
  loadedActions: LoadedAction[],
  deps: ExecutorDeps,
): Promise<void> {
  const variableCache = new VariableReadCache((scope, key, userId) =>
    repo.getVariable(deps.db, scope, key, userId),
  );
  for (const action of loadedActions) {
    const { trigger } = action;
    const conditionTree = trigger.conditionTree as unknown as ConditionNode | undefined;
    if (!triggerAcceptsEvent(conditionTree, event.type)) continue;
    const matched = await evaluateConditionTree(conditionTree, {
      event,
      getVariable: (scope, key, userId) => variableCache.get(scope, key, userId),
    });
    if (!matched) continue;

    const cooldownScope = trigger.cooldownScope === 'per-user' ? 'per-user' : 'global';
    // Atomic check-and-set — see redis.ts's tryAcquireCooldown for why this replaced the old
    // Postgres read-then-write, which raced under concurrent events.
    const acquired = await tryAcquireCooldown(
      deps.publisher,
      trigger.id,
      cooldownScope,
      event.source.userId,
      trigger.cooldownMs,
    );
    if (!acquired) continue;

    await runAction(action, event, deps);
  }
}
