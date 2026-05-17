/**
 * Adaptive poll interval: starts at the configured floor, doubles (capped)
 * on quota/rate warnings, and eases back down on sustained success. Quota
 * is per-streamer now (BYO OAuth client), so this is a safety margin, not
 * a workaround for a shared-quota pool.
 */
export class AdaptivePoller {
  private backoffFactor = 1;

  constructor(
    private readonly baseMs: number,
    private readonly maxMs: number,
  ) {}

  /** `serverRecommendedMs` is YouTube's own pollingIntervalMillis — never poll faster than that. */
  nextInterval(serverRecommendedMs?: number): number {
    const base = Math.max(this.baseMs, serverRecommendedMs ?? 0);
    return Math.min(this.maxMs, Math.round(base * this.backoffFactor));
  }

  onQuotaWarning(): void {
    this.backoffFactor = Math.min(8, this.backoffFactor * 2);
  }

  onSuccess(): void {
    if (this.backoffFactor > 1) {
      this.backoffFactor = Math.max(1, this.backoffFactor * 0.9);
    }
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
