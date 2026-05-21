export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  factor?: number;
  /** Fraction of the raw delay randomized in either direction, to avoid reconnect storms. */
  jitterRatio?: number;
}

/** Exponential backoff with jitter. TikTok connections drop far more often than Twitch/YouTube's. */
export class ExponentialBackoff {
  private attempt = 0;
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly factor: number;
  private readonly jitterRatio: number;

  constructor(options: BackoffOptions = {}) {
    this.baseMs = options.baseMs ?? 1_000;
    this.maxMs = options.maxMs ?? 60_000;
    this.factor = options.factor ?? 2;
    this.jitterRatio = options.jitterRatio ?? 0.2;
  }

  reset(): void {
    this.attempt = 0;
  }

  /** Delay in ms before the next attempt, advancing internal state. */
  next(): number {
    const raw = Math.min(this.maxMs, this.baseMs * this.factor ** this.attempt);
    this.attempt += 1;
    const spread = raw * this.jitterRatio;
    return Math.round(raw - spread / 2 + Math.random() * spread);
  }
}
