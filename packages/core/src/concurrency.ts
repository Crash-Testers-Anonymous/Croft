/**
 * Bounds how many inbound events are processed concurrently. Redis's consumer-group read loop
 * (see @streamtool/shared's consumeEventsGroup) fetches entries faster than a slow downstream
 * handler can drain them — an unbounded `onEvent` here would mean a raid or gift-sub bomb opens
 * unboundedly many concurrent DB connections and action-step executions at once. This queues
 * excess work instead of firing it all at once; it does not drop events.
 *
 * This bounds CONCURRENCY, not backlog depth — the queue below can still grow arbitrarily large
 * if events arrive faster than `limit` lets them drain. That's covered separately, one layer up:
 * consumeEventsGroup's own `maxInFlight` option stops reading MORE entries off the stream once
 * too many are already in flight (dispatched to this limiter but not yet resolved), so the
 * backlog's upper bound is `maxInFlight`, not "however many events Redis delivered before anyone
 * noticed" — and anything not yet read stays safely in the stream rather than in this queue.
 */
export class ConcurrencyLimiter {
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  /** Work waiting for a free slot — not yet started. */
  get pending(): number {
    return this.queue.length;
  }

  /** Resolves once nothing is running or queued. Used by graceful shutdown (see
   * packages/shared/src/shutdown.ts) to bound how long it waits for in-flight event handling to
   * finish before Postgres/Redis are closed out from under it — bounded by the caller's own
   * shutdown deadline, not by this loop. */
  async waitIdle(pollMs = 100): Promise<void> {
    while (this.running > 0 || this.queue.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}
