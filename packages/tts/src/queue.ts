/**
 * Single FIFO playback queue — tts/sfx/media, one item plays at a time,
 * priority-ordered (alert > event > chat). Deliberately decoupled from
 * db/engines/redis: callers inject how to resolve an item's audio and what
 * to do on state changes/completion, so this file is pure control flow.
 */
import { randomUUID } from 'node:crypto';

export type QueueItemType = 'tts' | 'sfx' | 'media';
export type QueuePriority = 'alert' | 'event' | 'chat';

const PRIORITY_RANK: Record<QueuePriority, number> = { alert: 0, event: 1, chat: 2 };

/** Backstop for engines/spawns that don't have (or fail to honor) their own timeout — never blocks the queue forever. */
const DEFAULT_RESOLVE_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_DURATION_MS = 120_000;
/** Songs may be longer: media.ts refuses a video over 10 minutes. */
const MEDIA_MAX_DURATION_MS = 600_000;
const DEFAULT_MAX_PENDING = 200;
/** How long past an item's duration the queue waits for a player's ack before advancing by itself
 * (no player connected, or autoplay blocked). Covers the player's start-up latency. */
const ACK_GRACE_MS = 5_000;
/** How often waitForIdle() re-checks queue state while polling for shutdown draining. */
const IDLE_POLL_INTERVAL_MS = 50;

export interface QueueItem {
  id: string;
  type: QueueItemType;
  priority: QueuePriority;
  payload: Record<string, unknown>;
  enqueuedAt: string;
}

export interface ResolvedAudio {
  /** Full HTTP path clients fetch the audio from (e.g. `/audio/<id>.mp3` or `/sfx-files/<name>`). */
  url: string;
  contentType: string;
  durationMs: number;
  /** Deletes the underlying file(s), if any — called once the item has finished/been skipped/discarded. Omit for persisted library content (SFX) that must survive past this play. */
  cleanup?: () => Promise<void>;
}

export interface NowPlaying {
  item: QueueItem;
  audioUrl: string;
  contentType: string;
  durationMs: number;
  /** True when the resolved audio was longer than maxDurationMs and got cut off. */
  truncated: boolean;
  startedAt: string;
}

export interface QueueState {
  current: NowPlaying | null;
  pending: QueueItem[];
  droppedCount: number;
}

export interface PlaybackQueueDeps {
  /** Synthesizes/looks up/fetches the item's audio. Throwing (or timing out) skips the item and logs. */
  resolveAudio: (item: QueueItem) => Promise<ResolvedAudio>;
  /** Called once an item has actually finished (or been skipped) playing. */
  onHistory: (item: QueueItem) => void;
  /** Called after every state change — publish to Redis/REST callers here. */
  onUpdate: (state: QueueState) => void;
  onError?: (item: QueueItem, err: unknown) => void;
  /** Called when an item is taken off by hand before it played: removed, or skipped while its audio
   * was still being made. */
  onRemoved?: (item: QueueItem) => void;
  /** Called when an item is dropped to stay under maxPending — surface this so the dashboard can show it happened. */
  onDropped?: (item: QueueItem) => void;
  /** Hard cap in case duration probing is wildly wrong — never blocks the queue forever. Default 2 minutes. */
  maxDurationMs?: number;
  /** See ACK_GRACE_MS. */
  ackGraceMs?: number;
  /** Backstop timeout around resolveAudio in case an engine/spawn hangs without honoring its own timeout. Default 90s. */
  resolveTimeoutMs?: number;
  /** Caps `pending` — past this, the oldest lowest-priority item is dropped to make room. Default 200. */
  maxPending?: number;
}

export class PlaybackQueue {
  private pending: QueueItem[] = [];
  private current: NowPlaying | null = null;
  private currentCleanup: (() => Promise<void>) | null = null;
  private resolving: QueueItem | null = null;
  private readonly skippedWhileResolving = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private droppedCount = 0;

  constructor(private readonly deps: PlaybackQueueDeps) {}

  enqueue(
    type: QueueItemType,
    priority: QueuePriority,
    payload: Record<string, unknown>,
  ): QueueItem {
    const item: QueueItem = {
      id: randomUUID(),
      type,
      priority,
      payload,
      enqueuedAt: new Date().toISOString(),
    };
    this.insertSorted(item);
    this.enforceCapacity();
    this.emit();
    void this.tryPlayNext();
    return item;
  }

  getState(): QueueState {
    return { current: this.current, pending: [...this.pending], droppedCount: this.droppedCount };
  }

  /** Resolves once the item(s) that were in-flight *at call time* finish, or immediately if the
   * queue is already idle. Used by graceful shutdown so a stream mid-synthesis/mid-playback isn't
   * cut off when the process exits.
   *
   * Deliberately only tracks the specific item id(s) captured up front, not "queue is idle" in
   * general: tryPlayNext() auto-advances to the next pending item the instant the current one
   * finishes, so a naive "wait until nothing is current/resolving" check would end up draining
   * the *entire* pending backlog (which could take arbitrarily long on a busy raid) instead of
   * just letting the one item already in flight finish. Callers should still race this against
   * their own timeout, since a stuck engine call could otherwise hang shutdown indefinitely. */
  waitForIdle(): Promise<void> {
    const targetIds = new Set<string>();
    if (this.current) targetIds.add(this.current.item.id);
    if (this.resolving) targetIds.add(this.resolving.id);
    if (targetIds.size === 0) return Promise.resolve();

    return new Promise((resolve) => {
      const check = () => {
        const stillInFlight =
          (this.current !== null && targetIds.has(this.current.item.id)) ||
          (this.resolving !== null && targetIds.has(this.resolving.id));
        if (!stillInFlight) {
          resolve();
          return;
        }
        setTimeout(check, IDLE_POLL_INTERVAL_MS);
      };
      check();
    });
  }

  /** Removes a pending item, or skips it if it's currently playing/resolving. Returns false if no match. */
  remove(id: string): boolean {
    if (this.current?.item.id === id) {
      this.skip();
      return true;
    }
    if (this.resolving?.id === id) {
      this.skippedWhileResolving.add(id);
      return true;
    }
    const index = this.pending.findIndex((i) => i.id === id);
    if (index === -1) return false;
    const [removed] = this.pending.splice(index, 1);
    this.deps.onRemoved?.(removed);
    this.emit();
    return true;
  }

  /** Removes every item that matches, the one playing included. */
  removeWhere(matches: (item: QueueItem) => boolean): void {
    const waiting = this.pending.filter(matches);
    // Waiting ones first: skipping the current one would start the next.
    for (const item of waiting) this.remove(item.id);
    for (const item of [this.resolving, this.current?.item]) {
      if (item && matches(item)) this.remove(item.id);
    }
  }

  /** Skips whatever is currently playing (or about to play, if still resolving audio). No-op if idle. */
  skip(): void {
    if (this.current) {
      this.clearTimer();
      const finished = this.current.item;
      const cleanup = this.currentCleanup;
      this.current = null;
      this.currentCleanup = null;
      this.deps.onHistory(finished);
      this.emit();
      void cleanup?.().catch((err) =>
        this.deps.onError?.(finished, new Error(`cleanup failed: ${(err as Error).message}`)),
      );
      void this.tryPlayNext();
      return;
    }
    if (this.resolving) {
      this.skippedWhileResolving.add(this.resolving.id);
    }
  }

  /** A player finished this item: advance now. A stale id (already skipped or timed out) is
   * ignored, so a late or second player's ack can never cut off the next item. */
  ack(id: string): boolean {
    if (this.current?.item.id !== id) return false;
    this.clearTimer();
    this.advance();
    return true;
  }

  /** Inserts keeping priority order (alert < event < chat) while preserving FIFO within a tier — O(n) shift, no full re-sort. */
  private insertSorted(item: QueueItem): void {
    const rank = PRIORITY_RANK[item.priority];
    let i = this.pending.length;
    while (i > 0 && PRIORITY_RANK[this.pending[i - 1].priority] > rank) {
      i--;
    }
    this.pending.splice(i, 0, item);
  }

  /** Drops the oldest item at the worst present priority tier until back under the cap. */
  private enforceCapacity(): void {
    const max = this.deps.maxPending ?? DEFAULT_MAX_PENDING;
    while (this.pending.length > max) {
      // pending is priority-sorted ascending rank, so the tail holds the
      // worst tier; its first entry is the oldest one in that tier.
      const worstRank = PRIORITY_RANK[this.pending[this.pending.length - 1].priority];
      const index = this.pending.findIndex((i) => PRIORITY_RANK[i.priority] === worstRank);
      const [dropped] = this.pending.splice(index, 1);
      this.droppedCount++;
      this.deps.onDropped?.(dropped);
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private async tryPlayNext(): Promise<void> {
    if (this.current || this.resolving || this.pending.length === 0) return;
    const item = this.pending.shift() as QueueItem;
    this.resolving = item;
    this.emit();

    const timeoutMs = this.deps.resolveTimeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS;
    let resolved: ResolvedAudio | null = null;
    try {
      resolved = await Promise.race([
        this.deps.resolveAudio(item),
        new Promise<never>((_, reject) => {
          setTimeout(
            () => reject(new Error(`resolveAudio timed out after ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (err) {
      this.deps.onError?.(item, err);
    }
    this.resolving = null;

    // Skipped/removed while resolving (a slow cloud API call, a yt-dlp
    // fetch) — never played, so no history entry. Still clean up any file
    // it managed to produce before losing the race, or it leaks on disk.
    if (this.skippedWhileResolving.delete(item.id)) {
      this.deps.onRemoved?.(item);
      void resolved?.cleanup?.().catch(() => {});
      void this.tryPlayNext();
      return;
    }
    if (!resolved) {
      void this.tryPlayNext();
      return;
    }

    const maxDurationMs =
      this.deps.maxDurationMs ??
      (item.type === 'media' ? MEDIA_MAX_DURATION_MS : DEFAULT_MAX_DURATION_MS);
    const durationMs = Math.min(resolved.durationMs, maxDurationMs);
    this.current = {
      item,
      audioUrl: resolved.url,
      contentType: resolved.contentType,
      durationMs,
      truncated: resolved.durationMs > maxDurationMs,
      startedAt: new Date().toISOString(),
    };
    this.currentCleanup = resolved.cleanup ?? null;
    this.emit();
    this.timer = setTimeout(
      () => this.advance(),
      durationMs + (this.deps.ackGraceMs ?? ACK_GRACE_MS),
    );
  }

  private advance(): void {
    if (!this.current) return;
    const finished = this.current.item;
    const cleanup = this.currentCleanup;
    this.current = null;
    this.currentCleanup = null;
    this.timer = null;
    this.deps.onHistory(finished);
    this.emit();
    void cleanup?.().catch((err) =>
      this.deps.onError?.(finished, new Error(`cleanup failed: ${(err as Error).message}`)),
    );
    void this.tryPlayNext();
  }

  private emit(): void {
    this.deps.onUpdate(this.getState());
  }
}
