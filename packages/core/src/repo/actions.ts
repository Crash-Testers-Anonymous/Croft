/**
 * Enabled-event-action loading (the trigger-matching hot path) + scheduled/timer triggers. Split
 * out of what used to be one 924-line repo.ts — see this directory's own index.ts (repo.ts) for
 * the split rationale.
 */
import { actionSteps, actions, type Database, scheduledTriggers, triggers } from '@streamtool/db';
import { and, eq, inArray } from 'drizzle-orm';
import { cronDue } from '../cron.js';

export interface LoadedAction {
  id: number;
  name: string;
  trigger: typeof triggers.$inferSelect;
  steps: (typeof actionSteps.$inferSelect)[];
}

// --- Action cache ---
//
// Previously this reloaded every enabled action (plus one query per action
// for its steps — N+1) on EVERY inbound event. At 50 actions and 100
// events/sec that's ~5,100 queries/sec before any action does real work.
// Instead: load once, cache in memory, and invalidate explicitly from the
// HTTP write paths (see http.ts) — plus a Redis broadcast (see redis.ts's
// publishActionsChanged/subscribeToActionsChanged) so an edit made against
// one core replica's REST API invalidates every other replica's cache too.

let cachedActions: LoadedAction[] | null = null;

export function invalidateActionCache(): void {
  cachedActions = null;
}

/** All enabled actions with their trigger and ordered steps, for event-based matching. Cached — see above. */
export async function loadEnabledEventActions(db: Database): Promise<LoadedAction[]> {
  if (cachedActions) return cachedActions;

  const rows = await db
    .select()
    .from(actions)
    .innerJoin(triggers, eq(triggers.actionId, actions.id))
    .where(and(eq(actions.enabled, true), eq(triggers.triggerType, 'event')));

  const actionIds = rows.map((row) => row.actions.id);
  const stepsByAction = new Map<number, (typeof actionSteps.$inferSelect)[]>();
  if (actionIds.length > 0) {
    const steps = await db
      .select()
      .from(actionSteps)
      .where(inArray(actionSteps.actionId, actionIds))
      .orderBy(actionSteps.position);
    for (const step of steps) {
      const list = stepsByAction.get(step.actionId);
      if (list) list.push(step);
      else stepsByAction.set(step.actionId, [step]);
    }
  }

  cachedActions = rows.map((row) => ({
    id: row.actions.id,
    name: row.actions.name,
    trigger: row.triggers,
    steps: stepsByAction.get(row.actions.id) ?? [],
  }));
  return cachedActions;
}

export interface LoadedActionWithTrigger {
  id: number;
  name: string;
  enabled: boolean;
  description: string | null;
  trigger: typeof triggers.$inferSelect;
}

/**
 * All event-triggered actions with their trigger — enabled AND disabled, unlike
 * loadEnabledEventActions (which intentionally excludes disabled actions since it feeds the hot
 * event-matching path). Used by commands.ts's listCommands: a disabled command should still show
 * up on the Commands page, just marked disabled, rather than vanishing (publicCommands leaves it
 * out). Not cached — read only from the Dashboard's Commands page and public-api's short-TTL-cached
 * /commands proxy, nowhere near the per-event hot path loadEnabledEventActions guards.
 */
export async function loadAllEventActionsWithTriggers(
  db: Database,
): Promise<LoadedActionWithTrigger[]> {
  const rows = await db
    .select()
    .from(actions)
    .innerJoin(triggers, eq(triggers.actionId, actions.id))
    .where(eq(triggers.triggerType, 'event'));

  return rows.map((row) => ({
    id: row.actions.id,
    name: row.actions.name,
    enabled: row.actions.enabled,
    description: row.actions.description,
    trigger: row.triggers,
  }));
}

const CRON_GRACE_MS = 60_000;

/** Timer triggers due to run right now: the interval is over, or the cron schedule came up. */
export async function loadDueScheduledTriggers(db: Database) {
  const now = Date.now();
  const rows = await db
    .select()
    .from(scheduledTriggers)
    .innerJoin(actions, eq(actions.id, scheduledTriggers.actionId))
    .where(and(eq(scheduledTriggers.enabled, true), eq(actions.enabled, true)));

  return rows.filter((row) => {
    const { intervalMs, cronExpr, lastRunAt } = row.scheduled_triggers;
    const last = lastRunAt ? new Date(lastRunAt).getTime() : 0;
    if (intervalMs) return now - last >= intervalMs;
    // Not further back than this: a schedule missed while core was down is not made up for later.
    return Boolean(
      cronExpr && cronDue(cronExpr, new Date(Math.max(last, now - CRON_GRACE_MS)), new Date(now)),
    );
  });
}

export async function markScheduledTriggerRan(db: Database, id: number): Promise<void> {
  await db
    .update(scheduledTriggers)
    .set({ lastRunAt: new Date() })
    .where(eq(scheduledTriggers.id, id));
}

export async function loadActionSteps(db: Database, actionId: number) {
  return db
    .select()
    .from(actionSteps)
    .where(eq(actionSteps.actionId, actionId))
    .orderBy(actionSteps.position);
}
