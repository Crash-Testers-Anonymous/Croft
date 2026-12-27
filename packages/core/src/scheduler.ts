/**
 * Two background loops: scheduled/timer triggers (Phase 2's new trigger
 * type) and watch-time accrual (Phase 2's loyalty system). Both are plain
 * setInterval polling loops — fine at this scale, no job queue needed.
 */
import { randomUUID } from 'node:crypto';
import type { Database } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { sql } from 'drizzle-orm';
import { applyTimerGates } from './engine/timer-tick.js';
import { type ExecutorDeps, runActionById } from './executor.js';
import * as repo from './repo.js';

const log = createLogger('core').child({ module: 'scheduler' });

const SCHEDULER_POLL_MS = 5000;
const WATCHTIME_TICK_MS = 60_000;
// 5 ticks' grace before treating a viewer as gone — long enough to absorb a missed presence
// signal or brief reconnect, short enough that someone who actually left stops earning points
// within a few minutes. Matters most for TikTok, whose WebCast protocol never emits viewer.leave
// (see repo.ts's touchActiveViewer/pruneStaleActiveViewers doc comments) — without this, a
// TikTok viewer who joined once and left hours ago would keep accruing points forever.
const PRESENCE_STALE_MS = WATCHTIME_TICK_MS * 5;
// Once a day is plenty for a delete-by-age sweep — unlike the trigger/watch-time loops this
// isn't reacting to anything time-sensitive, just keeping chat_messages/events from growing
// unbounded. Overridable via env for anyone who wants tighter pruning without a full redeploy.
const RETENTION_PRUNE_INTERVAL_MS = Number(
  process.env.CORE_RETENTION_PRUNE_INTERVAL_MS ?? 24 * 60 * 60 * 1000,
);
// Matches the checkbox default on the Dashboard's Settings page (see
// packages/dashboard/lib/settings-actions.ts) — 90 days balances "chat log / recap analytics
// stay useful for a while" against "this table doesn't grow forever for an opt-in feature no one
// is actively pruning." Overridden per-install via the same dashboard-settings config the
// chat/event logging toggles live in, not hardcoded here beyond this fallback.
// 14, not 90: the events table is an append-only, high-volume firehose (TikTok `like`/`share`
// alone routinely runs 10k+ rows per stream), and a self-hosted install has no operator watching
// disk usage — 90 days of that at real stream volume adds up to millions of rows well before
// anyone notices. 14 days is enough for "what happened this week/last stream" (the dashboard's
// own use of this data — recent activity feed, analytics recap) without letting a single-VPS
// Postgres volume grow unbounded by default. Still fully operator-configurable (see the
// Settings page / settings-actions.ts) for anyone who wants longer history and has the disk for it.
export const DEFAULT_RETENTION_DAYS = 14;

// Arbitrary bigint keys namespacing these two locks in Postgres's advisory-lock keyspace —
// only meaningful as constants shared across every core process, not tied to any table/row.
// Pick new ones if this file ever grows a third lock-guarded loop.
const SCHEDULED_TRIGGER_LOCK_KEY = 727_100_01;
const WATCH_TIME_LOCK_KEY = 727_100_02;
const RETENTION_PRUNE_LOCK_KEY = 727_100_03;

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
      // The transaction only claims what is due (under the lock, marking it run). The actions run
      // after it commits: an action writes rows the claim touched, and a delay step would hold the
      // transaction idle until Postgres killed it.
      const claimed: number[] = [];
      await deps.db.transaction(async (tx) => {
        const db = tx as unknown as Database;
        if (!(await tryAdvisoryLock(db, SCHEDULED_TRIGGER_LOCK_KEY))) return;

        const due = await applyTimerGates(db, await repo.loadDueScheduledTriggers(db));
        for (const row of due) {
          await repo.markScheduledTriggerRan(db, row.scheduled_triggers.id);
          claimed.push(row.actions.id);
        }
      });
      for (const actionId of claimed) {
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
        // One timer failing must not stop the others that were claimed with it.
        try {
          await runActionById(actionId, syntheticEvent, deps, 0, { origin: 'timer' });
        } catch (err) {
          log.error('scheduled action failed', { actionId, error: err });
        }
      }
    } catch (err) {
      log.error('error running scheduled triggers', { error: err });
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
 *
 * Rate is per-platform and DB-driven (repo.getWatchTimeRates — TTL-cached, see
 * repo/settings.ts), not a fixed constant, so a streamer can set e.g. a higher
 * TikTok rate than Twitch from the Settings page without a redeploy. Any
 * platform not explicitly configured falls back to DEFAULT_POINTS_PER_TICK,
 * so an install that's never touched this setting behaves exactly as it did
 * before per-platform rates existed. `testOverrideRate`, if provided, skips
 * the DB read entirely and uses that single flat rate for every platform —
 * exists solely so scheduler.test.ts can exercise this loop without a real
 * `getWatchTimeRates` call; production callers (index.ts) never pass it.
 */
export function startWatchTimeLoop(deps: ExecutorDeps, testOverrideRate?: number): NodeJS.Timeout {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await deps.db.transaction(async (tx) => {
        const db = tx as unknown as Database;
        if (!(await tryAdvisoryLock(db, WATCH_TIME_LOCK_KEY))) return;

        await repo.pruneStaleActiveViewers(db, PRESENCE_STALE_MS);
        const ratesPerPlatform =
          testOverrideRate === undefined ? await repo.getWatchTimeRates(db) : {};
        const defaultRate = testOverrideRate ?? repo.DEFAULT_POINTS_PER_TICK;
        // One statement for every active viewer instead of one sequential round-trip per viewer —
        // at 10k concurrent viewers the old loop was 10k one-at-a-time updates every 60s.
        await repo.accrueWatchTimePoints(db, ratesPerPlatform, defaultRate);
      });
    } catch (err) {
      log.error('error running watch-time accrual', { error: err });
    } finally {
      running = false;
    }
  }, WATCHTIME_TICK_MS);
}

/**
 * Prunes chat_messages/events rows older than the configured retention window (see
 * getLoggingSettings' retentionDays, falling back to DEFAULT_RETENTION_DAYS). Same
 * setInterval + `running` re-entrancy guard as the two loops above — this file's own header
 * comment ("plain setInterval polling loops — fine at this scale, no job queue needed") already
 * covers the rationale, so this reuses it rather than introducing a different scheduling
 * mechanism just for retention.
 *
 * Unlike the two loops above, the advisory lock here is acquired (and released, on commit) in
 * its OWN short transaction — it does NOT wrap the prune itself (C5 in the engineering review).
 * repo.pruneOldLogs' pruneInBatches already deletes in bounded batches with a short yield between
 * each specifically so no single statement runs long enough to bloat the table or starve
 * autovacuum — but that only holds if each batch's DELETE actually commits on its own. The
 * previous version here ran the entire multi-batch prune inside one wrapping
 * `deps.db.transaction(...)` (required to keep `pg_try_advisory_xact_lock` held for the prune's
 * duration, since that lock auto-releases on commit) — which silently defeated the batching:
 * every DELETE was still part of one long-lived transaction holding a connection and starving
 * autovacuum for the whole run, live-verified as a full sequential scan pattern and measurable
 * table bloat (22MB for 9,832 live tuples vs. the similarly-sized `events` table's 9.7MB).
 *
 * The trade: the lock's mutual-exclusion window now only covers "did another process start a
 * prune in this same instant," not "for this process's entire prune run." That's an acceptable
 * narrowing here, not a correctness gap — this lock is defense-in-depth against a misconfigured
 * `kubectl scale` (core is single-replica by design, see the Helm replica guard/H1), and even a
 * genuine overlap wouldn't corrupt anything: two processes both running pruneInBatches
 * concurrently would just do some redundant, idempotent delete work against already-deleted rows.
 */
export function startRetentionPruneLoop(deps: ExecutorDeps): NodeJS.Timeout {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const acquired = await deps.db.transaction(async (tx) => {
        return tryAdvisoryLock(tx as unknown as Database, RETENTION_PRUNE_LOCK_KEY);
      });
      if (!acquired) return;

      const settings = await repo.getLoggingSettings(deps.db);
      const retentionDays = settings.retentionDays ?? DEFAULT_RETENTION_DAYS;
      const { chatMessagesDeleted, eventsDeleted } = await repo.pruneOldLogs(
        deps.db,
        retentionDays,
      );
      if (chatMessagesDeleted > 0 || eventsDeleted > 0) {
        log.info('retention prune completed', {
          chatMessagesDeleted,
          eventsDeleted,
          retentionDays,
        });
      }
    } catch (err) {
      log.error('error running retention prune', { error: err });
    } finally {
      running = false;
    }
  }, RETENTION_PRUNE_INTERVAL_MS);
}
