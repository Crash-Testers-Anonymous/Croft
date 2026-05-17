import type { Redis } from 'ioredis';
import type { TikTokAdapter, TikTokUser } from './adapter.js';
import { ExponentialBackoff } from './backoff.js';
import { GiftComboBuffer } from './gift-combo-buffer.js';
import * as normalize from './normalize.js';
import { publishEvent } from './redis.js';
import { Throttle } from './throttle.js';

export interface ConnectionManagerOptions {
  /** Min ms between published like/viewer-count updates. TikTok can fire these many times a second. */
  throttleMs?: number;
}

/**
 * Owns one TikTok live connection's lifecycle: connect, reconnect with
 * backoff, gift combo buffering, like/viewer-count throttling, and
 * publishing normalized StreamEvents. No business logic — purely wiring.
 */
export class ConnectionManager {
  private readonly backoff = new ExponentialBackoff();
  private readonly giftBuffer = new GiftComboBuffer();
  private readonly likeThrottle: Throttle<{ user: TikTokUser; likeCount: number }>;
  private readonly viewerThrottle: Throttle<number>;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private wasConnected = false;

  constructor(
    private readonly adapter: TikTokAdapter,
    private readonly publisher: Redis,
    private username: string,
    private sessionId: string | undefined,
    options: ConnectionManagerOptions = {},
  ) {
    const throttleMs = options.throttleMs ?? 2_000;

    this.likeThrottle = new Throttle(
      throttleMs,
      (_key, value) => this.publish(normalize.normalizeLike(value.user, value.likeCount)),
      (prev, next) => ({ user: next.user, likeCount: prev.likeCount + next.likeCount }),
    );
    this.viewerThrottle = new Throttle(throttleMs, (_key, value) =>
      this.publish(normalize.normalizeViewerCount(value)),
    );

    adapter.on('connected', () => {
      this.wasConnected = true;
      this.backoff.reset();
      this.publish(normalize.normalizeStreamOnline());
    });

    adapter.on('disconnected', () => {
      for (const event of this.giftBuffer.flush()) this.publish(normalize.normalizeGift(event));
      if (this.wasConnected) {
        this.wasConnected = false;
        this.publish(normalize.normalizeStreamOffline());
      }
      this.scheduleReconnect();
    });

    adapter.on('error', (err) => {
      console.error(`[tiktok] connection error for @${this.username}:`, err.message);
    });

    adapter.on('chat', (event) => this.publish(normalize.normalizeChat(event)));

    adapter.on('gift', (event) => {
      const combined = this.giftBuffer.handle(event);
      if (combined) this.publish(normalize.normalizeGift(combined));
    });

    adapter.on('follow', (event) => this.publish(normalize.normalizeFollow(event)));
    adapter.on('share', (event) => this.publish(normalize.normalizeShare(event)));
    adapter.on('viewerJoin', (event) => this.publish(normalize.normalizeViewerJoin(event)));

    adapter.on('like', (event) => {
      this.likeThrottle.push('likes', { user: event.user, likeCount: event.likeCount });
    });

    adapter.on('roomUser', (event) => {
      this.viewerThrottle.push('viewers', event.viewerCount);
    });

    adapter.on('streamEnd', () => {
      this.publish(normalize.normalizeStreamOffline('stream ended'));
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.attemptConnect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.likeThrottle.clear();
    this.viewerThrottle.clear();
    await this.adapter.disconnect();
  }

  /** Swap in new config (e.g. the streamer changed their username in the dashboard) and reconnect. */
  async updateConfig(username: string, sessionId: string | undefined): Promise<void> {
    if (username === this.username && sessionId === this.sessionId) return;
    this.username = username;
    this.sessionId = sessionId;
    await this.adapter.disconnect();
    this.backoff.reset();
    await this.attemptConnect();
  }

  isConnected(): boolean {
    return this.adapter.isConnected();
  }

  private async attemptConnect(): Promise<void> {
    try {
      await this.adapter.connect(this.username, { sessionId: this.sessionId });
    } catch (err) {
      console.error(`[tiktok] failed to connect to @${this.username}:`, (err as Error).message);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.backoff.next();
    console.log(`[tiktok] reconnecting to @${this.username} in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) void this.attemptConnect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private publish(event: normalize.UnsentStreamEvent): void {
    void publishEvent(this.publisher, event).catch((err) => {
      console.error('[tiktok] failed to publish event:', err);
    });
  }
}
