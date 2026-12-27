import { createLogger } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { TikTokAdapter, TikTokUser } from './adapter.js';
import { ExponentialBackoff } from './backoff.js';
import { GiftComboBuffer } from './gift-combo-buffer.js';
import * as normalize from './normalize.js';
import { publishEvent } from './redis.js';
import { Throttle } from './throttle.js';

const log = createLogger('tiktok');

export interface ConnectionManagerOptions {
  /** Min ms between published like/viewer-count updates. TikTok can fire these many times a second. */
  throttleMs?: number;
  /** How often, while connected, to double-check the room is actually still live via
   * adapter.checkIsLive() rather than trusting the WebSocket's own connection state. See
   * scheduleLivenessCheck's doc comment for why this exists at all. */
  livenessCheckMs?: number;
  /** Called on every check that finds the room live (keeps the stream session fresh). */
  heartbeat?: () => Promise<void>;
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
  private livenessTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private wasConnected = false;
  private readonly livenessCheckMs: number;
  private readonly heartbeat: () => Promise<void>;

  constructor(
    private readonly adapter: TikTokAdapter,
    private readonly publisher: Redis,
    private username: string,
    private sessionId: string | undefined,
    options: ConnectionManagerOptions = {},
  ) {
    const throttleMs = options.throttleMs ?? 2_000;
    this.livenessCheckMs = options.livenessCheckMs ?? 60_000;
    this.heartbeat = options.heartbeat ?? (async () => {});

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
      this.scheduleLivenessCheck();
    });

    adapter.on('disconnected', () => {
      if (this.livenessTimer) {
        clearTimeout(this.livenessTimer);
        this.livenessTimer = null;
      }
      for (const event of this.giftBuffer.flush()) this.publish(normalize.normalizeGift(event));
      if (this.wasConnected) {
        this.wasConnected = false;
        this.publish(normalize.normalizeStreamOffline());
      }
      this.scheduleReconnect();
    });

    adapter.on('error', (err) => {
      log.error('connection error', { username: this.username, error: err });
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
      // Keyed per user, not a single shared 'likes' key — otherwise likes from
      // different viewers landing in the same throttle window get summed
      // together and published under whichever user's like happened to be
      // the last to arrive, misattributing everyone else's count to them.
      this.likeThrottle.push(event.user.userId, { user: event.user, likeCount: event.likeCount });
    });

    adapter.on('roomUser', (event) => {
      this.viewerThrottle.push('viewers', event.viewerCount);
    });

    adapter.on('streamEnd', () => {
      // The library always follows a control-message stream end with its own
      // internal disconnect() → 'disconnected' event. Clear wasConnected here
      // so that handler's `if (this.wasConnected)` guard doesn't publish a
      // second, redundant stream.offline right behind this one.
      if (this.wasConnected) {
        this.wasConnected = false;
        this.publish(normalize.normalizeStreamOffline('stream ended'));
      }
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.attemptConnect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.livenessTimer) clearTimeout(this.livenessTimer);
    this.livenessTimer = null;
    this.likeThrottle.clear();
    this.viewerThrottle.clear();
    await this.adapter.disconnect();
  }

  /** Swap in new config (e.g. the streamer changed their username in the dashboard) and reconnect. */
  async updateConfig(username: string, sessionId: string | undefined): Promise<void> {
    if (username === this.username && sessionId === this.sessionId) return;
    this.username = username;
    this.sessionId = sessionId;
    // The adapter fires 'disconnected' synchronously from within disconnect(),
    // before it resolves. Guard with `stopped` (as stop() does) so that
    // handler's scheduleReconnect() doesn't arm a timer here — left unguarded,
    // that stale timer fires ~1 backoff interval after the manual reconnect
    // below already succeeded, opening a second live connection to the same
    // room and doubling every downstream event.
    this.stopped = true;
    await this.adapter.disconnect();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopped = false;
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
      log.error('failed to connect', { username: this.username, error: err });
      this.scheduleReconnect();
    }
  }

  /**
   * The WebSocket connection state (`adapter.isConnected()`) isn't a reliable signal that the
   * room is still actually live — TikTok's WebCast protocol doesn't emit a clean
   * 'disconnected'/'streamEnd' event for every way a stream can end (app killed, network drop
   * mid-broadcast), so the socket can sit open indefinitely after the streamer actually went
   * offline. Observed in production: /health kept reporting connected: true for hours after the
   * streamer's account had gone offline, with zero log lines in between — no error, no
   * reconnect attempt, nothing, because nothing ever told the connector the room had ended.
   * This periodically asks the TikTok API directly (fetchIsLive, independent of the socket)
   * and, if it disagrees with our belief that we're connected, forces a real disconnect —
   * which flows through the normal 'disconnected' handler above (flips wasConnected, publishes
   * stream.offline, schedules a reconnect attempt that'll naturally pick back up once the
   * streamer goes live again).
   */
  private scheduleLivenessCheck(): void {
    if (this.livenessTimer) return;
    this.livenessTimer = setTimeout(async () => {
      this.livenessTimer = null;
      if (this.stopped || !this.wasConnected) return;
      let stillLive: boolean;
      try {
        stillLive = await this.adapter.checkIsLive();
      } catch (err) {
        log.error('liveness check failed, will retry next interval', {
          username: this.username,
          error: err,
        });
        this.scheduleLivenessCheck();
        return;
      }
      if (!stillLive) {
        log.info(`liveness check: @${this.username} is no longer live, disconnecting`, {
          username: this.username,
        });
        await this.adapter.disconnect();
        return; // the 'disconnected' handler above does the rest (including NOT rescheduling
        // this timer — it only gets rearmed by the next 'connected' event).
      }
      await this.heartbeat().catch((err) =>
        log.error('failed to refresh the live session', { error: err }),
      );
      this.scheduleLivenessCheck();
    }, this.livenessCheckMs);
    this.livenessTimer.unref();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.backoff.next();
    log.info(`reconnecting to @${this.username} in ${delay}ms`, {
      username: this.username,
      delayMs: delay,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) void this.attemptConnect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private publish(event: normalize.UnsentStreamEvent): void {
    void publishEvent(this.publisher, event).catch((err) => {
      log.error('failed to publish event', { error: err });
    });
  }
}
