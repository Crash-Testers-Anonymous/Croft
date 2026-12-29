/**
 * The action engine: event arrives → trigger matching (condition tree +
 * cooldown) → action-step chain execution via the Phase 13 plugin registry.
 */
import type { Database } from '@streamtool/db';
import { actions as actionsTable } from '@streamtool/db';
import {
  type ActionStepContext,
  createLogger,
  directParts,
  type PartOptions,
  recordActionStepFailure,
  type StreamEvent,
  withHeard,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { type ConditionNode, evaluateConditionTree } from './conditions.js';
import {
  isQuietAction,
  MAX_ACTION_CHAIN_DEPTH,
  MAX_STEPS_PER_RUN,
  REPORTING_STEPS,
  refuseCall,
  type StepLike,
} from './engine/flow.js';
import { redact, redactStepParams } from './engine/redact.js';
import type { RunOrigin, RunRow, RunStore, TraceEntry } from './engine/runs.js';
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
  /** Run history and per-action queues. Without it actions just run. */
  runs?: RunStore;
}

/** What runAction actually needs — deliberately NOT LoadedAction, which also carries a `trigger`
 * that only exists for actions reached through event-trigger matching. Actions run "by id" (the
 * WS DoAction request, the REST test-fire endpoint, scheduled triggers, points.redeem's linked
 * action) have no trigger context, so making it optional-but-typed-as-required and papering over
 * that with `undefined as never` was a type hole waiting to become a null deref. */
type RunnableAction = Pick<LoadedAction, 'id' | 'name' | 'steps'>;

/** Where a run came from. */
export interface RunFrom {
  origin?: RunOrigin;
  /** Ids of the actions that led here, for action.run's loop protection. */
  chain?: number[];
  /** The queue this run is inside, if any. */
  queue?: string | null;
  /** Existing history row (a queued run that is now starting). */
  runId?: number;
  /** For an event reader: called right before the first step. An error before it is safe to retry, so
   * the action does not start when its run cannot be recorded. */
  begin?: () => void;
  /** The event was delivered before, so the action may be in its queue already. */
  redelivered?: boolean;
}

interface RunState {
  deps: ExecutorDeps;
  event: StreamEvent;
  queue: string | null;
  runId: number | null;
  trace: TraceEntry[];
  executed: number;
}

/** One action's position in a chain of calls. */
interface Frame {
  actionId: number;
  chain: number[];
  depth: number;
  level: number;
  /** Prefix naming where this list sits inside the action, e.g. "2.1." for a random branch. */
  path: string;
}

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

/** Runs a list of steps in order. False when one failed; a non-matching `conditional` just ends
 * this list (not the list that called it). */
async function runSteps(
  steps: StepLike[],
  frame: Frame,
  state: RunState,
  onStep?: () => void,
): Promise<boolean> {
  const context = buildContext(state.deps, state.event, frame.actionId);
  for (const [index, step] of steps.entries()) {
    const impl = actionStepRegistry.get(step.stepType);
    if (!impl) {
      context.log(
        `unknown action step type "${step.stepType}" (action ${frame.actionId}) — skipping`,
      );
      continue;
    }
    const entry: TraceEntry = {
      stepType: step.stepType,
      params: redactStepParams(step.stepType, step.params ?? {}),
      ok: false,
      level: frame.level,
    };
    state.trace.push(entry);
    const fail = (error: string | undefined) => {
      entry.ok = false;
      entry.error = redact(error) as string | undefined;
      context.log(`step "${step.stepType}" failed on action ${frame.actionId}: ${error}`);
      recordActionStepFailure(step.stepType);
      return false;
    };
    if (++state.executed > MAX_STEPS_PER_RUN) {
      return fail(`stopped after ${MAX_STEPS_PER_RUN} steps in one run`);
    }
    let params = step.params ?? {};
    // chat.rotate keeps its place in the list per step.
    if (step.stepType === 'chat.rotate') {
      params = { ...params, _actionId: frame.actionId, _step: `${frame.path}${index}` };
    }
    // Only here: for other events params are used as written. Custom code reads event.data instead.
    if (context.event.type === 'voice.heard' && step.stepType !== 'code.execute') {
      params = withHeard(params, context.event.data as { word: string; said: string });
    }
    // Lets the service that carries out a dispatched step report a failure into this run.
    if (state.runId && REPORTING_STEPS.has(step.stepType)) {
      params = { ...params, _runId: state.runId };
    }
    let result: Awaited<ReturnType<typeof impl.execute>>;
    try {
      result = await impl.execute(context, params);
    } catch (err) {
      entry.error = redact((err as Error).message) as string;
      throw err;
    }
    onStep?.();
    if (!result.ok) return fail(result.error);
    entry.ok = true;
    const output = result.output as
      | {
          matched?: boolean;
          note?: string;
          linkedActionId?: unknown;
          steps?: StepLike[];
          actionId?: number;
          branch?: number;
        }
      | undefined;
    if (output?.note) entry.note = redact(output.note) as string;

    // `conditional` steps short-circuit the rest of the chain when they don't match.
    if (step.stepType === 'conditional' && output?.matched === false) break;

    if (step.stepType === 'random' && output?.steps) {
      const path = `${frame.path}${index}.${output.branch ?? 0}.`;
      if (!(await runSteps(output.steps, { ...frame, level: frame.level + 1, path }, state))) {
        return false;
      }
    }
    if (step.stepType === 'action.run' && typeof output?.actionId === 'number') {
      const problem = await callAction(output.actionId, frame, state, entry);
      if (problem) return fail(problem);
    }
    // points.redeem (dashboard-driven redemptions) and redeem.command (the !redeem chat command,
    // which wraps the same repo.redeemStoreItem) both report a linkedActionId when the redeemed
    // item's fulfillment type is 'action_trigger' (see plugins/builtin.ts) — this is the executor
    // side of actually running it, which neither step can do itself (they only have
    // ActionStepContext, not ExecutorDeps/runActionById).
    if (
      (step.stepType === 'points.redeem' || step.stepType === 'redeem.command') &&
      frame.depth < MAX_ACTION_CHAIN_DEPTH &&
      typeof output?.linkedActionId === 'number'
    ) {
      await runActionById(output.linkedActionId, state.event, state.deps, frame.depth + 1, {
        origin: 'redeem',
        chain: frame.chain,
        queue: state.queue,
      });
    }
  }
  return true;
}

async function loadAction(deps: ExecutorDeps, actionId: number) {
  const [action] = await deps.db
    .select()
    .from(actionsTable)
    .where(eq(actionsTable.id, actionId))
    .limit(1);
  if (!action) return null;
  const steps = await repo.loadActionSteps(deps.db, actionId);
  return { id: action.id, name: action.name, enabled: action.enabled, steps };
}

/** action.run: the called action runs right here, unless it belongs to another queue, in which
 * case it waits its turn there. Returns why the call was refused, if it was. */
async function callAction(
  target: number,
  frame: Frame,
  state: RunState,
  entry: TraceEntry,
): Promise<string | null> {
  const refusal = refuseCall(frame.chain, frame.depth, target);
  if (refusal) return refusal;
  const action = await loadAction(state.deps, target);
  if (!action) return `action ${target} does not exist`;
  if (!action.enabled) {
    entry.note = `"${action.name}" is turned off — skipped`;
    return null;
  }
  const depth = frame.depth + 1;
  const queue = state.deps.runs ? await state.deps.runs.queueFor(target) : null;
  if (state.deps.runs && queue && queue !== state.queue) {
    const queued = await state.deps.runs.enqueue(
      {
        actionId: action.id,
        actionName: action.name,
        origin: 'action',
        event: state.event,
        chain: frame.chain,
        depth,
      },
      queue,
    );
    entry.note = queued ? `"${action.name}" waits in queue "${queue}"` : `queue "${queue}" is full`;
    return null;
  }
  entry.note = `ran "${action.name}"`;
  const ok = await runSteps(
    action.steps,
    { actionId: target, chain: [...frame.chain, target], depth, level: frame.level + 1, path: '' },
    state,
  );
  return ok ? null : `"${action.name}" failed`;
}

/** Runs one action's ordered steps sequentially against a triggering event. Stops early if a step
 * fails. Ignores the action's queue — see startAction for that. */
export async function runAction(
  action: RunnableAction,
  event: StreamEvent,
  deps: ExecutorDeps,
  chainDepth = 0,
  from: RunFrom = {},
): Promise<{ ok: boolean; ranSteps: number }> {
  const newRun = {
    actionId: action.id,
    actionName: action.name,
    origin: from.origin ?? 'event',
    event,
    chain: from.chain,
    depth: chainDepth,
  };
  // Guards that run on every chat line are only recorded when they fail.
  const quiet = isQuietAction(action.steps);
  let runId = from.runId ?? null;
  if (!runId && !quiet) runId = (await deps.runs?.begin(newRun, !!from.begin)) ?? null;
  from.begin?.();
  const state: RunState = {
    deps,
    event,
    queue: from.queue ?? null,
    runId,
    trace: [],
    executed: 0,
  };
  let ranSteps = 0;
  let ok = false;
  try {
    ok = await runSteps(
      action.steps,
      {
        actionId: action.id,
        chain: [...(from.chain ?? []), action.id],
        depth: chainDepth,
        level: 0,
        path: '',
      },
      state,
      () => ranSteps++,
    );
  } finally {
    if (deps.runs) {
      if (!runId && quiet && !ok) runId = await deps.runs.begin(newRun);
      if (runId) await deps.runs.finish(runId, ok, state.trace);
    }
  }
  return { ok, ranSteps };
}

/** Runs an action now, or puts it in its queue if it has one. Returns false when it only queued. */
export async function startAction(
  action: RunnableAction,
  event: StreamEvent,
  deps: ExecutorDeps,
  chainDepth = 0,
  from: RunFrom = {},
): Promise<boolean> {
  const queue = deps.runs ? await deps.runs.queueFor(action.id) : null;
  if (deps.runs && queue && queue !== from.queue) {
    if (from.redelivered && (await deps.runs.hasRun({ actionId: action.id, event }))) return false;
    await deps.runs.enqueue(
      {
        actionId: action.id,
        actionName: action.name,
        origin: from.origin ?? 'event',
        event,
        chain: from.chain,
        depth: chainDepth,
      },
      queue,
    );
    return false;
  }
  await runAction(action, event, deps, chainDepth, from);
  return true;
}

/** Runs an action by id, loading its steps fresh — used by scheduled triggers, the WS DoAction
 * request, the REST test-fire endpoint, and points.redeem's linked-action chaining. */
export async function runActionById(
  actionId: number,
  event: StreamEvent,
  deps: ExecutorDeps,
  chainDepth = 0,
  from: RunFrom = { origin: 'manual' },
): Promise<void> {
  const action = await loadAction(deps, actionId);
  if (!action) return;
  await startAction(action, event, deps, chainDepth, from);
}

/** The queue worker's side: a waiting run whose turn has come. */
export async function runQueued(row: RunRow, deps: ExecutorDeps): Promise<void> {
  const action = row.actionId ? await loadAction(deps, row.actionId) : null;
  if (!action) {
    await deps.runs?.finish(row.id, false, [
      { stepType: 'queue', params: {}, ok: false, error: 'the action was deleted', level: 0 },
    ]);
    return;
  }
  const event = (row.liveEvent ?? row.event) as unknown as StreamEvent;
  await runAction(action, event, deps, row.depth, {
    origin: row.origin as RunOrigin,
    chain: row.chain,
    queue: row.queue,
    runId: row.id,
  });
}

/** Evaluates every enabled event-trigger action against an inbound StreamEvent and runs the matches.
 *
 * `variableCache` (see variable-cache.ts) is scoped to exactly this one call: it's constructed
 * fresh below and never escapes this function, so a variable read for THIS event's trigger
 * evaluations is deduped across however many triggers reference the same (scope, key, userId),
 * but a later, separate `handleInboundEvent` call for the NEXT event always starts with an empty
 * cache and reads fresh from Postgres — see variable-cache.ts's top comment for why that scope
 * (and not a cross-event TTL cache) is the safe choice here.
 *
 * Each matching action is a part of its own (docs/develop/redis-streams.md section 4): one that
 * could not start is tried again, one that stopped half way is not, and neither holds up the rest. */
export async function handleInboundEvent(
  event: StreamEvent,
  loadedActions: LoadedAction[],
  deps: ExecutorDeps,
  parts = directParts(),
  options: PartOptions = {},
): Promise<void> {
  const variableCache = new VariableReadCache((scope, key, userId) =>
    repo.getVariable(deps.db, scope, key, userId),
  );
  let matchError: unknown;
  for (const action of loadedActions) {
    const { trigger } = action;
    const conditionTree = trigger.conditionTree as unknown as ConditionNode | undefined;
    if (!triggerAcceptsEvent(conditionTree, event.type)) continue;
    let matched: boolean;
    try {
      matched = await evaluateConditionTree(conditionTree, {
        event,
        getVariable: (scope, key, userId) => variableCache.get(scope, key, userId),
      });
    } catch (err) {
      matchError = err;
      continue;
    }
    if (!matched) continue;

    const start = async (begin: () => void) => {
      const cooldownScope = trigger.cooldownScope === 'per-user' ? 'per-user' : 'global';
      // Atomic check-and-set — see redis.ts's tryAcquireCooldown for why this replaced the old
      // Postgres read-then-write, which raced under concurrent events.
      const acquired = await tryAcquireCooldown(
        deps.publisher,
        trigger.id,
        cooldownScope,
        event.source.userId,
        trigger.cooldownMs,
        event.id,
        parts.redelivered,
      );
      if (!acquired) return;
      await startAction(action, event, deps, 0, { begin, redelivered: parts.redelivered });
    };
    await parts.once(`action:${action.id}`, start, {
      ...options,
      onNotStarted: async (why, cutOff) => {
        if (isQuietAction(action.steps)) return;
        const run = {
          actionId: action.id,
          actionName: action.name,
          origin: 'event',
          event,
        } as const;
        await deps.runs?.recordNotRun(run, cutOff ? 'interrupted' : 'skipped', why);
      },
    });
  }
  if (matchError) throw matchError;
}
