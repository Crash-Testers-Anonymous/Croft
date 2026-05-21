/**
 * Two background loops: scheduled/timer triggers (Phase 2's new trigger
 * type) and watch-time accrual (Phase 2's loyalty system). Both are plain
 * setInterval polling loops — fine at this scale, no job queue needed.
 */
import { randomUUID } from 'node:crypto';
import type { StreamEvent } from '@streamtool/shared';
import { type ExecutorDeps, runActionById } from './executor.js';
import * as repo from './repo.js';

const SCHEDULER_POLL_MS = 5000;
const WATCHTIME_TICK_MS = 60_000;
const DEFAULT_POINTS_PER_TICK = 1;

export function startScheduledTriggerLoop(deps: ExecutorDeps): NodeJS.Timeout {
  // Without this, a tick that takes longer than SCHEDULER_POLL_MS to run (a slow action step, a
  // DB blip) overlaps with the next tick and can fire the same due trigger twice.
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const due = await repo.loadDueScheduledTriggers(deps.db);
      for (const row of due) {
        const syntheticEvent: StreamEvent = {
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          platform: 'internal',
          type: 'chat.command',
          source: { userId: 'scheduler', username: 'scheduler', displayName: 'Scheduled Trigger' },
          data: {},
        };
        await runActionById(row.actions.id, syntheticEvent, deps);
        await repo.markScheduledTriggerRan(deps.db, row.scheduled_triggers.id);
      }
    } catch (err) {
      console.error('[core:scheduler] error running scheduled triggers:', err);
    } finally {
      running = false;
    }
  }, SCHEDULER_POLL_MS);
}

/**
 * Awards points-per-minute to every currently active viewer (tracked via
 * viewer.join/viewer.leave events from Twitch/TikTok — see active_viewers).
 * YouTube has no reliable per-viewer presence API, so it's excluded here by
 * default; if a future connector starts populating active_viewers for
 * 'youtube' from chat activity as a best-effort proxy, this loop picks it
 * up automatically since it doesn't filter by platform.
 */
export function startWatchTimeLoop(
  deps: ExecutorDeps,
  pointsPerTick = DEFAULT_POINTS_PER_TICK,
): NodeJS.Timeout {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      // One statement for every active viewer instead of one sequential round-trip per viewer —
      // at 10k concurrent viewers the old loop was 10k one-at-a-time updates every 60s.
      await repo.accrueWatchTimePoints(deps.db, pointsPerTick);
    } catch (err) {
      console.error('[core:scheduler] error running watch-time accrual:', err);
    } finally {
      running = false;
    }
  }, WATCHTIME_TICK_MS);
}
