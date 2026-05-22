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
}

export interface NowPlaying {
  item: QueueItem;
  audioUrl: string;
  contentType: string;
  durationMs: number;
  startedAt: string;
}

export interface QueueState {
  current: NowPlaying | null;
  pending: QueueItem[];
}

export interface PlaybackQueueDeps {
  /** Synthesizes/looks up/fetches the item's audio. Throwing skips the item and logs. */
  resolveAudio: (item: QueueItem) => Promise<ResolvedAudio>;
  /** Called once an item has actually finished (or been skipped) playing. */
  onHistory: (item: QueueItem) => void;
  /** Called after every state change — publish to Redis/REST callers here. */
  onUpdate: (state: QueueState) => void;
  onError?: (item: QueueItem, err: unknown) => void;
  /** Hard cap in case duration probing is wildly wrong — never blocks the queue forever. Default 2 minutes. */
  maxDurationMs?: number;
}

export class PlaybackQueue {
  private pending: QueueItem[] = [];
  private current: NowPlaying | null = null;
  private resolving: QueueItem | null = null;
  private readonly skippedWhileResolving = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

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
    this.pending.push(item);
    // Array.prototype.sort is stable (guaranteed since ES2019) — a full
    // re-sort on every enqueue still preserves FIFO order within a priority.
    this.pending.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
    this.emit();
    void this.tryPlayNext();
    return item;
  }

  getState(): QueueState {
    return { current: this.current, pending: [...this.pending] };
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
    this.pending.splice(index, 1);
    this.emit();
    return true;
  }

  /** Skips whatever is currently playing (or about to play, if still resolving audio). No-op if idle. */
  skip(): void {
    if (this.current) {
      this.clearTimer();
      const finished = this.current.item;
      this.current = null;
      this.deps.onHistory(finished);
      this.emit();
      void this.tryPlayNext();
      return;
    }
    if (this.resolving) {
      this.skippedWhileResolving.add(this.resolving.id);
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

    let resolved: ResolvedAudio | null = null;
    try {
      resolved = await this.deps.resolveAudio(item);
    } catch (err) {
      this.deps.onError?.(item, err);
    }
    this.resolving = null;

    // Skipped/removed while resolving (a slow cloud API call, a yt-dlp
    // fetch) — never played, so no history entry, just move on.
    if (this.skippedWhileResolving.delete(item.id) || !resolved) {
      void this.tryPlayNext();
      return;
    }

    const durationMs = Math.min(resolved.durationMs, this.deps.maxDurationMs ?? 120_000);
    this.current = {
      item,
      audioUrl: resolved.url,
      contentType: resolved.contentType,
      durationMs,
      startedAt: new Date().toISOString(),
    };
    this.emit();
    this.timer = setTimeout(() => this.advance(), durationMs);
  }

  private advance(): void {
    if (!this.current) return;
    const finished = this.current.item;
    this.current = null;
    this.timer = null;
    this.deps.onHistory(finished);
    this.emit();
    void this.tryPlayNext();
  }

  private emit(): void {
    this.deps.onUpdate(this.getState());
  }
}
