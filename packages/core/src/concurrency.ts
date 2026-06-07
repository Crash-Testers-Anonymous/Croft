/**
 * Bounds how many inbound events are processed concurrently. ioredis keeps
 * delivering pub/sub messages regardless of how fast the previous one was
 * handled — an unbounded async handler on the event subscription means a
 * raid or gift-sub bomb opens unboundedly many concurrent DB connections and
 * action-step executions at once. This queues excess work instead of firing
 * it all at once; it does not drop events.
 *
 * This is a stopgap, not the real fix: proper backpressure needs Redis
 * Streams (XREADGROUP) instead of pub/sub, which also gives durability
 * across a `core` restart — pub/sub silently drops events in flight today.
 * That's a larger, separate migration; this keeps one replica from falling
 * over in the meantime.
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
