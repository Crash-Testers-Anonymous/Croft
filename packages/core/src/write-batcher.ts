/**
 * Buffers the three per-chat-message Postgres writes (chat_messages insert, events insert,
 * active_viewers presence touch) in memory and flushes each as one multi-row statement on a
 * short interval, instead of one round-trip per message (H3 in the engineering review).
 *
 * The review measured a raid/hype-moment burst — chat jumping from a few messages/sec to ~200/s
 * for a few seconds — as ~400 unbatched Postgres writes/s with no batching at all, the first
 * thing to fail under load on hardware that's typically a streamer's own PC (already running a
 * game and OBS). Batching turns that into a handful of multi-row statements per flush interval
 * instead, at the cost of up to FLUSH_INTERVAL_MS of latency before a chat message/presence
 * touch actually lands in Postgres — acceptable for a log table and a presence signal, neither
 * of which anything in the hot action-trigger path (packages/core/src/plugins/dispatch.ts) reads
 * synchronously.
 *
 * In-process buffering, not the review's literally-suggested "move viewer presence to Redis with
 * a periodic flush" — deliberately. Redis would only earn its keep here if there were multiple
 * core processes that needed to share one buffer, but core is a hard single-replica service by
 * design (see H1's re-grading in the engineering review and the Helm chart's replica guard,
 * `core-hpa.yaml`) — there is no second process to coordinate with. An in-process array is
 * strictly simpler than adding Redis as an intermediate durability layer for what's opt-in chat
 * log data and an already-best-effort presence signal (see repo/viewers.ts's touchActiveViewer
 * doc comment — TikTok never emits viewer.leave, so this was already an approximation, not a
 * precise durability-critical count). Worst case on an unclean process crash: up to
 * FLUSH_INTERVAL_MS of buffered rows are lost — the same order of data loss an unflushed OS
 * write buffer would risk, and nothing the loyalty economy depends on (accrueWatchTimePoints
 * reads active_viewers on its own independent 60s tick in scheduler.ts, not from this buffer).
 *
 * viewer.join/viewer.leave (upsertActiveViewer/removeActiveViewer in repo/viewers.ts) are NOT
 * buffered here — they're much lower-volume than per-message presence touches (one per
 * join/leave, not one per chat message), so batching them buys little while adding a window
 * where a just-joined viewer wouldn't yet show up in active_viewers if something read it
 * mid-buffer.
 *
 * Module-level state, matching logging.ts's own openSessionIdByPlatform cache convention — core
 * is a single-process service (see the doc comment above), so there's exactly one of these
 * buffers ever alive, started once from index.ts.
 */
import type { Database } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import * as repo from './repo.js';

const log = createLogger('core').child({ module: 'write-batcher' });

/** How often buffered rows are flushed to Postgres. Short enough that a chat message/presence
 * touch is never meaningfully stale for anything that might read it (the dashboard's recent-
 * activity feed polls on a multi-second cadence already), long enough to actually batch a raid
 * burst into a handful of statements instead of one per message. */
const FLUSH_INTERVAL_MS = Number(process.env.CORE_WRITE_BATCH_INTERVAL_MS ?? 500);

/** Size-triggered early flush — protects against the buffer growing unbounded if something
 * upstream is producing faster than FLUSH_INTERVAL_MS can drain (a very large raid, or a flush
 * itself running slow), and keeps latency bounded for exactly the burst scenario H3 is about
 * instead of making a large burst wait a full extra interval on top of however long it took to
 * fill the buffer. */
const MAX_BUFFER_SIZE = Number(process.env.CORE_WRITE_BATCH_MAX_SIZE ?? 200);

/** While the database is away, up to this many rows wait; then the oldest go. */
const MAX_KEPT_ROWS = 10_000;
/** Rows per statement, well under Postgres's limit of 65,535 parameters. */
const ROWS_PER_INSERT = 1000;

/** The database refuses this row itself (SQLSTATE class 22 or 23), so trying again is no use. */
function isRefused(err: unknown): boolean {
  const { code, cause } = err as { code?: unknown; cause?: { code?: unknown } };
  return /^2[23]/.test(String(code ?? cause?.code ?? ''));
}

/** Rows waiting for one table. A failed batch is written later, but only once. */
class RowBuffer<T> {
  rows: T[] = [];
  /** A batch whose answer was lost: it may be in the database already. */
  private unsure: T[] = [];
  private flushing: Promise<void> | null = null;

  constructor(
    private readonly what: string,
    private readonly insert: (db: Database, rows: T[]) => Promise<unknown>,
    /** Whether this row is there. A batch is one statement, so one row tells for all of it. */
    private readonly exists: (db: Database, row: T) => Promise<boolean>,
  ) {}

  push(row: T): void {
    this.rows.push(row);
    if (this.rows.length > MAX_KEPT_ROWS) this.rows.shift();
    // Exactly: while the database is away there are more, and the timer tries again.
    if (this.rows.length === MAX_BUFFER_SIZE) void this.flush();
  }

  /** Never rejects. One at a time, so an unsure batch is looked up before anything follows it. */
  async flush(): Promise<void> {
    this.flushing ??= this.run().finally(() => {
      this.flushing = null;
    });
    await this.flushing;
  }

  private async run(): Promise<void> {
    const db = activeDb;
    if (!db) return;
    try {
      const [first] = this.unsure;
      if (first && !(await this.exists(db, first))) this.rows.unshift(...this.unsure);
      this.unsure = [];
      while (this.rows.length > 0) await this.write(db, this.rows.splice(0, ROWS_PER_INSERT));
    } catch (err) {
      log.error(`failed to flush buffered ${this.what}, trying again with the next flush`, {
        count: this.unsure.length + this.rows.length,
        error: err,
      });
    }
  }

  private async write(db: Database, batch: T[]): Promise<void> {
    try {
      await this.insert(db, batch);
    } catch (err) {
      if (!isRefused(err)) {
        this.unsure = batch;
        throw err;
      }
      // One bad row must not take the others with it: halve until it is alone.
      if (batch.length === 1) {
        log.error(`the database refuses one of the buffered ${this.what}, dropped it`, {
          error: err,
        });
        return;
      }
      const half = Math.ceil(batch.length / 2);
      const rest = batch.slice(half);
      try {
        await this.write(db, batch.slice(0, half));
      } catch (lost) {
        this.rows.unshift(...rest);
        throw lost;
      }
      await this.write(db, rest);
    }
  }
}

interface ChatMessageRow {
  platform: string;
  sessionId: number | null;
  userId: string;
  username: string;
  displayName: string | null;
  content: string;
  timestamp: Date;
}

interface EventLogRow {
  platform: string;
  type: string;
  sourceUserId: string | null;
  sourceUsername: string | null;
  data: Record<string, unknown>;
  createdAt: Date;
}

const chatMessages = () =>
  new RowBuffer<ChatMessageRow>(
    'chat messages',
    (db, rows) => repo.insertChatMessages(db, rows),
    (db, row) => repo.chatMessageExists(db, row),
  );
const eventLogs = () =>
  new RowBuffer<EventLogRow>(
    'event log rows',
    (db, rows) => repo.insertEventLogs(db, rows),
    (db, row) => repo.eventLogExists(db, row),
  );
let chatMessageBuffer = chatMessages();
let eventLogBuffer = eventLogs();
// Keyed by `${platform}:${userId}` — repeated touches for the same viewer within one flush
// window collapse to a single bulk-update entry instead of N redundant ones (see
// touchActiveViewers' own doc comment in repo/viewers.ts for why a VALUES-list join, not a loop).
let viewerTouchBuffer = new Map<string, { platform: string; userId: string }>();

// Set once by startWriteBatcher() — lets bufferChatMessage/bufferEventLog/bufferViewerTouch below
// (called from logging.ts, which has no `db` of its own to thread through every enqueue call)
// trigger a size-triggered early flush without every call site needing a `db` argument.
let activeDb: Database | undefined;

export function bufferChatMessage(row: Omit<ChatMessageRow, 'timestamp'>): void {
  chatMessageBuffer.push({ ...row, timestamp: new Date() });
}

export function bufferEventLog(row: Omit<EventLogRow, 'createdAt'>): void {
  eventLogBuffer.push({ ...row, createdAt: new Date() });
}

export function bufferViewerTouch(platform: string, userId: string): void {
  viewerTouchBuffer.set(`${platform}:${userId}`, { platform, userId });
  if (viewerTouchBuffer.size >= MAX_BUFFER_SIZE) void flushViewerTouches();
}

async function flushViewerTouches(): Promise<void> {
  if (viewerTouchBuffer.size === 0 || !activeDb) return;
  const touches = [...viewerTouchBuffer.values()];
  viewerTouchBuffer = new Map();
  try {
    await repo.touchActiveViewers(activeDb, touches);
  } catch (err) {
    log.error('failed to flush buffered viewer presence touches', {
      count: touches.length,
      error: err,
    });
  }
}

/** Flushes every buffer, one statement each (skipped if empty) — used by both the periodic
 * timer and graceful shutdown's final drain. */
export async function flushAll(): Promise<void> {
  await Promise.all([chatMessageBuffer.flush(), eventLogBuffer.flush(), flushViewerTouches()]);
}

/** Starts the periodic flush loop — call once at startup (see index.ts), matching the
 * scheduler.ts convention of `startXLoop(deps) -> NodeJS.Timeout`, stopped via clearInterval
 * from registerGracefulShutdown's onStop (see index.ts). */
export function startWriteBatcher(db: Database): NodeJS.Timeout {
  activeDb = db;
  return setInterval(() => {
    void flushAll();
  }, FLUSH_INTERVAL_MS);
}

/** Graceful-shutdown hook — drains whatever's still buffered so a clean restart/deploy doesn't
 * silently drop the last (up to) FLUSH_INTERVAL_MS of chat messages/presence touches. */
export async function stopWriteBatcher(): Promise<void> {
  await flushAll();
}

/** Test-only escape hatch — module-level buffers would otherwise leak rows from one test into
 * the next. */
export function _resetWriteBatcherForTests(): void {
  chatMessageBuffer = chatMessages();
  eventLogBuffer = eventLogs();
  viewerTouchBuffer = new Map();
  activeDb = undefined;
}
