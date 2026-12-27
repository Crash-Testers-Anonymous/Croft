/**
 * Follower, sub, bits and tip goals. Targets come from the goals overlay's settings; progress is
 * the start value plus what support_events gained since the goal was switched on (or last reset).
 * In joke mode the target moves away each time chat gets close.
 */
import { type Database, goalState, supportEvents, type Tx } from '@streamtool/db';
import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import type { SupportKind } from './support.js';
import { unratedCurrency } from './tip-cup.js';

export const GOAL_KINDS = ['follow', 'sub', 'bits', 'tip'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];

const COUNTED: Record<GoalKind, SupportKind[]> = {
  follow: ['follow'],
  sub: ['sub', 'gift_sub'],
  bits: ['bits'],
  tip: ['tip', 'superchat'],
};

export interface GoalRules {
  target: number;
  joke: boolean;
  /** Percent of the target that counts as close. */
  closeAt: number;
  /** Percent of the original target that it moves each time. */
  step: number;
}

export function evaluateGoal(progress: number, moves: number, rules: GoalRules) {
  const stepSize = Math.max(1, Math.ceil((rules.target * rules.step) / 100));
  let count = rules.joke ? moves : 0;
  let target = rules.target + count * stepSize;
  if (rules.joke) {
    // Close but not there. A jump past the target wins: chat beat the joke.
    while (progress < target && progress >= (target * rules.closeAt) / 100) {
      count++;
      target += stepSize;
    }
  }
  return {
    target,
    moves: rules.joke ? count : moves,
    moved: count > moves,
    completed: progress >= target,
  };
}

export interface GoalConfig extends GoalRules {
  kind: GoalKind;
  label: string;
  start: number;
}

const DEFAULT_LABELS: Record<GoalKind, string> = {
  follow: 'Follower goal',
  sub: 'Sub goal',
  bits: 'Bits goal',
  tip: 'Tip goal',
};

/** The switched-on goals in the stored settings of the goals overlay. */
export function goalConfigs(settings: Record<string, unknown>): GoalConfig[] {
  const number = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return GOAL_KINDS.filter((kind) => settings[`${kind}On`] === true).map((kind) => ({
    kind,
    label: String(settings[`${kind}Label`] || DEFAULT_LABELS[kind]),
    start: number(settings[`${kind}Start`], 0),
    target: Math.max(1, number(settings[`${kind}Target`], 100)),
    joke: settings.jokeMode === true,
    closeAt: Math.min(99, Math.max(50, number(settings.jokeCloseAt, 90))),
    step: Math.max(1, number(settings.jokeStep, 25)),
  }));
}

export interface GoalView {
  kind: GoalKind;
  label: string;
  current: number;
  target: number;
  completed: boolean;
  /** Set once, when the change happens, so the overlay animates it only then. */
  justCompleted: boolean;
  moved: boolean;
}

/** Gives every switched-on goal a row (counting from now) and drops the others. Call before
 * recording an event, so the first one after switching on counts. */
export async function ensureGoals(tx: Tx, configs: GoalConfig[]): Promise<void> {
  const on = new Set<string>(configs.map((c) => c.kind));
  const off = GOAL_KINDS.filter((kind) => !on.has(kind));
  if (off.length) await tx.delete(goalState).where(inArray(goalState.kind, off));
  if (!configs.length) return;
  const [{ last }] = await tx
    .select({ last: sql<number>`coalesce(max(${supportEvents.id}), 0)`.mapWith(Number) })
    .from(supportEvents);
  await tx
    .insert(goalState)
    .values(configs.map((c) => ({ kind: c.kind, afterId: last })))
    .onConflictDoNothing();
}

async function progressSince(db: Database | Tx, kind: GoalKind, afterId: number): Promise<number> {
  const value =
    kind === 'follow'
      ? sql`count(distinct (${supportEvents.platform}, ${supportEvents.userId}))`
      : kind === 'tip'
        ? sql`coalesce(sum(${supportEvents.money}::numeric), 0)`
        : sql`coalesce(sum(${supportEvents.quantity}), 0)`;
  const [row] = await db
    .select({ total: value.mapWith(Number) })
    .from(supportEvents)
    .where(and(inArray(supportEvents.kind, COUNTED[kind]), gt(supportEvents.id, afterId)));
  return Math.round(row.total * 100) / 100;
}

/** Current bars. With `save`, moved targets and completions are stored and flagged. */
export async function goalViews(
  db: Database | Tx,
  configs: GoalConfig[],
  save: boolean,
): Promise<GoalView[]> {
  const rows = await db.select().from(goalState);
  const views: GoalView[] = [];
  for (const config of configs) {
    const row = rows.find((r) => r.kind === config.kind);
    const current = config.start + (row ? await progressSince(db, config.kind, row.afterId) : 0);
    const result = evaluateGoal(current, row?.moves ?? 0, config);
    const justCompleted = save && result.completed && !row?.completedAt;
    if (save && row) {
      const completedAt = result.completed ? (row.completedAt ?? new Date()) : null;
      if (result.moves !== row.moves || completedAt !== row.completedAt) {
        await db
          .update(goalState)
          .set({ moves: result.moves, completedAt })
          .where(eq(goalState.kind, config.kind));
      }
    }
    views.push({
      kind: config.kind,
      label: config.label,
      current,
      target: result.target,
      completed: result.completed,
      justCompleted,
      moved: save && result.moved,
    });
  }
  return views;
}

/** Currencies the tip goal has received but cannot count, for lack of a conversion rate. */
export async function unratedSinceGoal(
  db: Database,
  rates: Record<string, number>,
): Promise<string[]> {
  const [goal] = await db.select().from(goalState).where(eq(goalState.kind, 'tip'));
  const rows = await db
    .selectDistinct({ currency: supportEvents.unratedCurrency })
    .from(supportEvents)
    .where(and(isNotNull(supportEvents.unratedCurrency), gt(supportEvents.id, goal?.afterId ?? 0)));
  return rows.flatMap((r) => unratedCurrency(r.currency, rates) ?? []);
}

/** Starts a goal over: it counts from now and its target is back where it was. */
export async function resetGoal(tx: Tx, kind: GoalKind): Promise<void> {
  await tx.delete(goalState).where(eq(goalState.kind, kind));
}
