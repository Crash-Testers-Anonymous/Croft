/** Gates on timer triggers: only while live, and after enough chat lines. */
import {
  actions,
  type Database,
  platformAccounts,
  scheduledTriggers,
  timerRules,
} from '@streamtool/db';
import { eq, gt, or, sql } from 'drizzle-orm';
import type { TimerGate } from '../engine/timers.js';

export async function loadTimerGates(db: Database): Promise<Map<number, TimerGate>> {
  const rows = await db.select().from(timerRules);
  return new Map(rows.map((r) => [r.actionId, r]));
}

export async function loadChatAccounts(db: Database) {
  return db
    .select({
      platform: platformAccounts.platform,
      role: platformAccounts.role,
      externalUserId: platformAccounts.externalUserId,
      username: platformAccounts.username,
      enabled: platformAccounts.enabled,
    })
    .from(platformAccounts);
}

/** When a gated timer last ran, for spacing them out. */
export async function lastGatedTimerRun(db: Database): Promise<Date | null> {
  const [row] = await db
    .select({ last: sql<string | null>`max(${scheduledTriggers.lastRunAt})` })
    .from(scheduledTriggers)
    .innerJoin(timerRules, eq(timerRules.actionId, scheduledTriggers.actionId))
    .where(or(eq(timerRules.onlyWhenLive, true), gt(timerRules.minChatLines, 0)));
  return row?.last ? new Date(row.last) : null;
}

export async function addChatLines(db: Database, lines: number): Promise<void> {
  await db
    .update(timerRules)
    .set({ chatLines: sql`${timerRules.chatLines} + ${lines}` })
    .where(gt(timerRules.minChatLines, 0));
}

export async function resetChatLines(db: Database, actionId: number): Promise<void> {
  await db.update(timerRules).set({ chatLines: 0 }).where(eq(timerRules.actionId, actionId));
}

export async function setTimerRule(
  db: Database,
  actionId: number,
  rule: { onlyWhenLive: boolean; minChatLines: number },
): Promise<boolean> {
  const [action] = await db
    .select({ id: actions.id })
    .from(actions)
    .where(eq(actions.id, actionId));
  if (!action) return false;
  await db
    .insert(timerRules)
    .values({ actionId, ...rule })
    .onConflictDoUpdate({ target: timerRules.actionId, set: { ...rule, chatLines: 0 } });
  return true;
}
