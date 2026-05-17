/**
 * Sliding-window token bucket for outbound chat.send. Twitch limits chat
 * accounts to ~20 msgs/30s (normal) or ~100 msgs/30s (verified bot, or any
 * account modded in the channel). Messages over the limit are QUEUED and
 * drained as capacity frees up — never dropped, never burst past the
 * window — so the bot account itself never gets flagged/rate-limited by
 * Twitch for spamming.
 */
export class ChatRateLimiter {
  private readonly sendTimestamps: number[] = [];
  private readonly queue: string[] = [];
  private drainTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly send: (text: string) => void,
    private capacity = 20,
    private readonly windowMs = 30_000,
  ) {}

  /** Updates the bucket size — call when mod status changes (e.g. bot gets modded mid-stream). */
  setCapacity(capacity: number): void {
    this.capacity = capacity;
  }

  enqueue(text: string): void {
    this.queue.push(text);
    this.drain();
  }

  get queueLength(): number {
    return this.queue.length;
  }

  private pruneWindow(): void {
    const cutoff = Date.now() - this.windowMs;
    while (this.sendTimestamps.length > 0 && this.sendTimestamps[0] < cutoff) {
      this.sendTimestamps.shift();
    }
  }

  private drain(): void {
    if (this.drainTimer) return;
    this.pruneWindow();

    while (this.queue.length > 0 && this.sendTimestamps.length < this.capacity) {
      const text = this.queue.shift();
      if (text === undefined) break;
      this.send(text);
      this.sendTimestamps.push(Date.now());
    }

    if (this.queue.length === 0) return;

    const oldest = this.sendTimestamps[0];
    const delay = Math.max(oldest + this.windowMs - Date.now(), 50);
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drain();
    }, delay);
  }
}
