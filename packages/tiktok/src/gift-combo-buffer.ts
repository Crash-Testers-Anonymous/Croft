import type { TikTokGiftEvent } from './adapter.js';

/**
 * tiktok-live-connector fires a `gift` event on every tick of a combo streak
 * (repeatCount incrementing) plus one final event with `repeatEnd: true`.
 * Only the final tick should become a StreamEvent — this buffers the
 * in-progress ticks and fires once.
 */
export class GiftComboBuffer {
  private readonly pending = new Map<string, TikTokGiftEvent>();

  /** Returns the combined gift event once its combo ends, otherwise null. */
  handle(event: TikTokGiftEvent): TikTokGiftEvent | null {
    if (!event.repeatEnd) {
      this.pending.set(event.groupId, event);
      return null;
    }
    this.pending.delete(event.groupId);
    return event;
  }

  /** Flush anything still in-flight (e.g. on disconnect) so combos aren't silently dropped. */
  flush(): TikTokGiftEvent[] {
    const remaining = [...this.pending.values()];
    this.pending.clear();
    return remaining;
  }
}
