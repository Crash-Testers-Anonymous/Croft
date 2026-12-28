/**
 * Run history and per-action queues, both on the action_runs table: a run waiting its turn is a
 * row with status 'queued', so a restart loses nothing. History writes never break an action.
 */
import { actionHistorySettings, actionQueues, actionRuns, type Database } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { and, desc, eq, getTableColumns, inArray, lt, notInArray, sql } from 'drizzle-orm';
import { keepsContent, NOT_STORED, privateTrace, storedEvent } from './history-event.js';
import { redact } from './redact.js';

const log = createLogger('core').child({ module: 'runs' });

export const DEFAULT_KEEP_DAYS = 7;
export const MAX_KEEP_DAYS = 365;
/** A raid must not build an alert backlog that plays for the rest of the stream. */
export const MAX_QUEUED_PER_QUEUE = 100;
/** Alerts still waiting after a restart this old are dropped instead of replayed. */
export const STALE_QUEUED_MS = 10 * 60_000;
const POLL_MS = 2000;
const MAX_UNFINISHED = 1000;

export type RunOrigin = 'event' | 'timer' | 'manual' | 'websocket' | 'redeem' | 'action' | 'rerun';

export interface TraceEntry {
  stepType: string;
  params: unknown;
  ok: boolean;
  error?: string;
  note?: string;
  /** 0 = the action's own step; higher inside random branches and called actions. */
  level: number;
}

export interface NewRun {
  actionId: number;
  actionName: string;
  origin: RunOrigin;
  event: StreamEvent;
  chain?: number[];
  depth?: number;
}

export type RunRow = typeof actionRuns.$inferSelect;
/** What leaves the store: never the real event of a waiting run. */
export type HistoryRow = Omit<RunRow, 'liveEvent'>;

const { liveEvent: _liveEvent, ...historyColumns } = getTableColumns(actionRuns);

export class RunStore {
  private queues: Map<number, string> | null = null;
  private readonly draining = new Set<string>();
  private execute: ((row: RunRow) => Promise<void>) | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Ended runs whose row still says 'running'. */
  private readonly unfinished = new Map<number, { ok: boolean; steps: TraceEntry[] }>();

  constructor(private readonly db: Database) {}

  invalidate(): void {
    this.queues = null;
  }

  async queueFor(actionId: number): Promise<string | null> {
    if (!this.queues) {
      const rows = await this.db.select().from(actionQueues);
      this.queues = new Map(rows.map((r) => [r.actionId, r.queue]));
    }
    return this.queues.get(actionId) ?? null;
  }

  async setQueue(actionId: number, queue: string | null): Promise<void> {
    if (queue) {
      await this.db
        .insert(actionQueues)
        .values({ actionId, queue })
        .onConflictDoUpdate({ target: actionQueues.actionId, set: { queue } });
    } else {
      await this.db.delete(actionQueues).where(eq(actionQueues.actionId, actionId));
    }
    this.invalidate();
  }

  async keepDays(): Promise<number> {
    const [row] = await this.db
      .select()
      .from(actionHistorySettings)
      .where(eq(actionHistorySettings.id, 1));
    return row?.keepDays ?? DEFAULT_KEEP_DAYS;
  }

  async setKeepDays(keepDays: number): Promise<void> {
    await this.db
      .insert(actionHistorySettings)
      .values({ id: 1, keepDays })
      .onConflictDoUpdate({ target: actionHistorySettings.id, set: { keepDays } });
    await this.prune();
  }

  private async values(run: NewRun) {
    return {
      actionId: run.actionId,
      actionName: run.actionName,
      origin: run.origin,
      event: storedEvent(run.event, await keepsContent(this.db, run.event)),
      chain: run.chain ?? [],
      depth: run.depth ?? 0,
    };
  }

  /** Records a run that is starting now. Null when history is off or the write failed. With
   * `needsDatabase` it is an error when the database is away altogether, for a caller that rather
   * starts the action later than half way. */
  async begin(run: NewRun, needsDatabase = false): Promise<number | null> {
    try {
      if ((await this.keepDays()) === 0) return null;
      const [row] = await this.db
        .insert(actionRuns)
        .values({ ...(await this.values(run)), status: 'running' })
        .returning({ id: actionRuns.id });
      return row.id;
    } catch (err) {
      if (needsDatabase) await this.db.execute(sql`SELECT 1`);
      log.error('failed to record action run', { actionId: run.actionId, error: err });
      return null;
    }
  }

  /** The action does not run for this event any more; `note` says why. One that a crash cut off may
   * have its row already, marked by recover(). */
  async recordNotRun(run: NewRun, status: 'interrupted' | 'skipped', note: string): Promise<void> {
    try {
      if ((await this.keepDays()) === 0 || (await this.hasRun(run))) return;
      await this.db.insert(actionRuns).values({
        ...(await this.values(run)),
        status,
        note,
        finishedAt: new Date(),
      });
    } catch (err) {
      log.error('failed to record action run', { actionId: run.actionId, error: err });
    }
  }

  /** Whether this action already has a run for this event. */
  async hasRun(run: Pick<NewRun, 'actionId' | 'event'>): Promise<boolean> {
    const [row] = await this.db
      .select({ id: actionRuns.id })
      .from(actionRuns)
      .where(
        and(
          eq(actionRuns.actionId, run.actionId),
          sql`${actionRuns.event} ->> 'id' = ${run.event.id}`,
        ),
      )
      .limit(1);
    return !!row;
  }

  /** A write that fails is repeated by the queue worker's timer. */
  async finish(id: number, ok: boolean, steps: TraceEntry[]): Promise<void> {
    this.unfinished.delete(id);
    try {
      const [row] = await this.db
        .select({ event: actionRuns.event })
        .from(actionRuns)
        .where(eq(actionRuns.id, id));
      const kept = row?.event.private ? privateTrace(steps) : steps;
      await this.db
        .update(actionRuns)
        .set({
          status: ok ? 'ok' : 'failed',
          liveEvent: null,
          steps: kept as unknown as Record<string, unknown>[],
          finishedAt: new Date(),
        })
        .where(eq(actionRuns.id, id));
    } catch (err) {
      log.error('failed to finish action run record, will retry', { runId: id, error: err });
      if (this.unfinished.size < MAX_UNFINISHED) this.unfinished.set(id, { ok, steps });
    }
  }

  /** A service that ran a dispatched step says it could not. */
  async report(runId: number, part: string, error: string): Promise<void> {
    const entry = JSON.stringify([redact({ part, error })]);
    // Another service's error text can name a viewer, so a private run keeps only which part failed.
    const bare = JSON.stringify([{ part: redact(part), error: NOT_STORED }]);
    await this.db
      .update(actionRuns)
      .set({
        reports: sql`${actionRuns.reports} || CASE WHEN ${actionRuns.event} ? 'private' THEN ${bare}::jsonb ELSE ${entry}::jsonb END`,
      })
      .where(eq(actionRuns.id, runId));
  }

  async enqueue(run: NewRun, queue: string): Promise<boolean> {
    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(actionRuns)
      .where(and(eq(actionRuns.queue, queue), eq(actionRuns.status, 'queued')));
    const full = count >= MAX_QUEUED_PER_QUEUE;
    const { raw: _raw, ...live } = run.event;
    const values = await this.values(run);
    try {
      await this.db.insert(actionRuns).values({
        ...values,
        // The action runs on the real event; finish/recover clear it.
        liveEvent: full ? null : (live as Record<string, unknown>),
        queue,
        status: full ? 'skipped' : 'queued',
        note: full ? `queue "${queue}" is full (${MAX_QUEUED_PER_QUEUE} waiting)` : null,
        finishedAt: full ? new Date() : null,
      });
    } catch (err) {
      // The query error repeats every value, so the real event would end up in the log.
      const { cause } = err as Error;
      throw new Error('could not put the action in its queue', { cause });
    }
    if (!full) this.kick(queue);
    return !full;
  }

  private async claim(queue: string): Promise<RunRow | null> {
    const next = this.db
      .select({ id: actionRuns.id })
      .from(actionRuns)
      .where(and(eq(actionRuns.queue, queue), eq(actionRuns.status, 'queued')))
      .orderBy(actionRuns.id)
      .limit(1)
      .for('update', { skipLocked: true });
    const [row] = await this.db
      .update(actionRuns)
      .set({ status: 'running' })
      .where(inArray(actionRuns.id, next))
      .returning();
    return row ?? null;
  }

  private async release(id: number): Promise<void> {
    await this.db.update(actionRuns).set({ status: 'queued' }).where(eq(actionRuns.id, id));
  }

  /** Runs a queue until it is empty. A second call while one is running does nothing. */
  kick(queue: string): void {
    if (!this.execute || this.draining.has(queue)) return;
    this.draining.add(queue);
    void (async () => {
      try {
        // Checked before claiming: a claimed run that is not started would be lost.
        while (this.execute) {
          const row = await this.claim(queue);
          if (!row) break;
          if (!this.execute) {
            await this.release(row.id);
            break;
          }
          try {
            await this.execute(row);
          } catch (err) {
            log.error('queued action failed', { runId: row.id, error: err });
            await this.finish(row.id, false, []);
          }
          if ((await this.keepDays()) === 0) {
            await this.db.delete(actionRuns).where(eq(actionRuns.id, row.id));
          }
        }
      } catch (err) {
        log.error('queue worker failed', { queue, error: err });
      } finally {
        this.draining.delete(queue);
      }
    })();
  }

  private async kickAll(): Promise<void> {
    const [first] = this.unfinished;
    if (first) {
      await this.finish(first[0], first[1].ok, first[1].steps);
      // It worked: the database is back, so do the rest.
      if (!this.unfinished.has(first[0])) {
        for (const [id, { ok, steps }] of [...this.unfinished]) await this.finish(id, ok, steps);
      }
    }
    const rows = await this.db
      .selectDistinct({ queue: actionRuns.queue })
      .from(actionRuns)
      .where(eq(actionRuns.status, 'queued'));
    for (const { queue } of rows) if (queue) this.kick(queue);
  }

  /** After a restart: a half-done run is never repeated, and stale waiting ones are dropped. */
  async recover(now = Date.now()): Promise<void> {
    await this.db
      .update(actionRuns)
      .set({
        status: 'interrupted',
        note: 'core restarted while this was running',
        liveEvent: null,
      })
      .where(eq(actionRuns.status, 'running'));
    await this.db
      .update(actionRuns)
      .set({ status: 'skipped', note: 'waited too long across a restart', liveEvent: null })
      .where(
        and(
          eq(actionRuns.status, 'queued'),
          lt(actionRuns.createdAt, new Date(now - STALE_QUEUED_MS)),
        ),
      );
  }

  startQueueWorker(execute: (row: RunRow) => Promise<void>): void {
    this.execute = execute;
    this.timer = setInterval(() => {
      void this.kickAll().catch((err) => log.error('queue poll failed', { error: err }));
    }, POLL_MS);
  }

  stop(): void {
    this.execute = null;
    if (this.timer) clearInterval(this.timer);
  }

  /** Drops what is waiting (all queues, or one). Returns how many. */
  async clearQueued(queue?: string): Promise<number> {
    const waiting = eq(actionRuns.status, 'queued');
    const rows = await this.db
      .delete(actionRuns)
      .where(queue ? and(waiting, eq(actionRuns.queue, queue)) : waiting)
      .returning({ id: actionRuns.id });
    return rows.length;
  }

  /** Keep-time clean-up. Waiting and running rows are never pruned. */
  async prune(now = Date.now()): Promise<number> {
    const keepDays = await this.keepDays();
    const rows = await this.db
      .delete(actionRuns)
      .where(
        and(
          notInArray(actionRuns.status, ['queued', 'running']),
          lt(actionRuns.createdAt, new Date(now - keepDays * 86_400_000)),
        ),
      )
      .returning({ id: actionRuns.id });
    return rows.length;
  }

  list(filter: { actionId?: number; status?: string; limit?: number }): Promise<HistoryRow[]> {
    const where = [
      filter.actionId ? eq(actionRuns.actionId, filter.actionId) : undefined,
      filter.status ? eq(actionRuns.status, filter.status) : undefined,
    ];
    return this.db
      .select(historyColumns)
      .from(actionRuns)
      .where(and(...where))
      .orderBy(desc(actionRuns.id))
      .limit(Math.min(filter.limit ?? 100, 500));
  }

  async get(id: number): Promise<HistoryRow | null> {
    const [row] = await this.db
      .select(historyColumns)
      .from(actionRuns)
      .where(eq(actionRuns.id, id));
    return row ?? null;
  }
}
