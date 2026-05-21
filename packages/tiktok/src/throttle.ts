/**
 * Coalesces high-frequency events (likes, viewer-count ticks) into at most
 * one emission per `intervalMs`, per key. TikTok can fire these fast enough
 * to flood Redis if published unthrottled.
 */
export class Throttle<T> {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly pending = new Map<string, T>();

  constructor(
    private readonly intervalMs: number,
    private readonly onFlush: (key: string, value: T) => void,
    private readonly reduce: (previous: T, next: T) => T = (_prev, next) => next,
  ) {}

  push(key: string, value: T): void {
    const existing = this.pending.get(key);
    this.pending.set(key, existing === undefined ? value : this.reduce(existing, value));

    if (this.timers.has(key)) return;

    const timer = setTimeout(() => {
      this.timers.delete(key);
      const flushed = this.pending.get(key);
      this.pending.delete(key);
      if (flushed !== undefined) this.onFlush(key, flushed);
    }, this.intervalMs);
    timer.unref();
    this.timers.set(key, timer);
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }
}
