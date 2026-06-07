/**
 * Two background loops: scheduled/timer triggers (Phase 2's new trigger
 * type) and watch-time accrual (Phase 2's loyalty system). Both are plain
 * setInterval polling loops — fine at this scale, no job queue needed.
 */
import { randomUUID } from 'node:crypto';
import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { sql } from 'drizzle-orm';
import { type ExecutorDeps, runActionById } from './executor.js';
import * as repo from './repo.js';

const SCHEDULER_POLL_MS = 5000;
const WATCHTIME_TICK_MS = 60_000;
const DEFAULT_POINTS_PER_TICK = 1;

// Arbitrary bigint keys namespacing these two locks in Postgres's advisory-lock keyspace —
// only meaningful as constants shared across every core process, not tied to any table/row.
// Pick new ones if this file ever grows a third lock-guarded loop.
const SCHEDULED_TRIGGER_LOCK_KEY = 727_100_01;
const WATCH_TIME_LOCK_KEY = 727_100_02;

/**
 * Defense in depth alongside the Helm replica guard (see hpa.core in
 * helm/streamtool/values.yaml, enforced by core-hpa.yaml): that guard fails
 * the chart render if core's replica count would exceed 1, but it can't stop
 * a manual `kubectl scale`, a non-Helm deployment, or two local dev
 * instances pointed at the same database. A `pg_try_advisory_xact_lock` held
 * for the lifetime of the caller's transaction means only one process can
 * ever be inside a given tick at a time — everyone else fails to acquire and
 * skips that tick outright, and the lock releases automatically on
 * commit/rollback so a crashed process can't wedge it.
 */
export async function tryAdvisoryLock(tx: Database, key: number): Promise<boolean> {
  const result = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${key}) AS locked`);
  const [row] = result.rows as Array<{ locked: boolean }>;
  return row?.locked === true;
}

export function startScheduledTriggerLoop(deps: ExecutorDeps): NodeJS.Timeout {
  // Without this, a tick that takes longer than SCHEDULER_POLL_MS to run (a slow action step, a
  // DB blip) overlaps with the next tick and can fire the same due trigger twice.
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await deps.db.transaction(async (tx) => {
        const db = tx as unknown as Database;
        if (!(await tryAdvisoryLock(db, SCHEDULED_TRIGGER_LOCK_KEY))) return;

        const due = await repo.loadDueScheduledTriggers(db);
        for (const row of due) {
          const syntheticEvent: StreamEvent = {
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            platform: 'internal',
            type: 'chat.command',
            source: {
              userId: 'scheduler',
              username: 'scheduler',
              displayName: 'Scheduled Trigger',
            },
            data: {},
          };
          await runActionById(row.actions.id, syntheticEvent, { ...deps, db });
          await repo.markScheduledTriggerRan(db, row.scheduled_triggers.id);
        }
      });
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
      await deps.db.transaction(async (tx) => {
        const db = tx as unknown as Database;
        if (!(await tryAdvisoryLock(db, WATCH_TIME_LOCK_KEY))) return;

        // One statement for every active viewer instead of one sequential round-trip per viewer —
        // at 10k concurrent viewers the old loop was 10k one-at-a-time updates every 60s.
        await repo.accrueWatchTimePoints(db, pointsPerTick);
      });
    } catch (err) {
      console.error('[core:scheduler] error running watch-time accrual:', err);
    } finally {
      running = false;
    }
  }, WATCHTIME_TICK_MS);
}
