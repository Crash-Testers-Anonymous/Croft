/** Applies the timer gates to the timers whose interval has passed. */
import type { Database } from '@streamtool/db';
import type { loadDueScheduledTriggers } from '../repo/actions.js';
import * as gatesRepo from '../repo/timer-rules.js';
import { getLiveSession } from '../stream-session.js';
import { hasPendingChatLines, takeChatLines } from './chat-lines.js';
import { isGated, selectTimers } from './timers.js';

type Due = Awaited<ReturnType<typeof loadDueScheduledTriggers>>;

export async function applyTimerGates(db: Database, due: Due, now = Date.now()): Promise<Due> {
  const lines = hasPendingChatLines() ? takeChatLines(await gatesRepo.loadChatAccounts(db)) : 0;
  if (lines > 0) await gatesRepo.addChatLines(db, lines);
  if (due.length === 0) return due;

  const gates = await gatesRepo.loadTimerGates(db);
  if (!due.some((row) => isGated(gates.get(row.actions.id)))) return due;

  const selected = selectTimers(
    due.map((row) => ({
      row,
      actionId: row.actions.id,
      intervalMs: row.scheduled_triggers.intervalMs ?? 0,
      lastRunAt: row.scheduled_triggers.lastRunAt,
    })),
    gates,
    (await getLiveSession(db))?.startedAt ?? null,
    await gatesRepo.lastGatedTimerRun(db),
    now,
  );
  for (const { actionId } of selected) {
    if (gates.get(actionId)?.minChatLines) await gatesRepo.resetChatLines(db, actionId);
  }
  return selected.map((t) => t.row);
}
