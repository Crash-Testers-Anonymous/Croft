/**
 * Twitch's EventSub only delivers stream.online/stream.offline on the actual transition — it does
 * not backfill a stream.online notification if this service (re)connects while the streamer is
 * already live, and a dropped/delayed offline notification (or a connector crash between the two
 * events) leaves core believing the stream is still live indefinitely: there's no TTL/expiry on
 * stream_sessions (see packages/core/src/repo/sessions.ts), so the dashboard's on-air indicator
 * can get stuck on with nothing to self-correct it.
 *
 * This periodically asks Twitch's Helix API directly (independent of the EventSub WebSocket)
 * whether the channel is actually live, and publishes a corrective stream.online/offline event
 * whenever its own last-known state disagrees — mirroring TikTok's scheduleLivenessCheck
 * (packages/tiktok/src/connection-manager.ts), which exists for the identical reason. Both target
 * events are safe to republish redundantly: startStreamSession/endStreamSession
 * (packages/core/src/repo/sessions.ts) are no-ops when the state already matches.
 */
import { createLogger, type StreamEvent } from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';
import type { Redis } from 'ioredis';
import { publishEvent } from './redis.js';

const log = createLogger('twitch');

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

const DEFAULT_RECONCILE_INTERVAL_MS = 3 * 60_000;

export class StreamReconciler {
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  /** null = not yet checked since start(); the first check just syncs to reality without
   * treating it as a "correction" worth a warn-level log. */
  private live: boolean | null = null;

  constructor(
    private readonly api: ApiClient,
    private readonly publisher: Redis,
    private readonly broadcasterId: string,
    private readonly broadcasterUsername: string,
    private readonly intervalMs = DEFAULT_RECONCILE_INTERVAL_MS,
    /** Called on every check that finds the channel live. */
    private readonly heartbeat: () => Promise<void> = async () => {},
  ) {}

  start(): void {
    this.stopped = false;
    void this.check();
  }

  /** As of the last check. */
  isLive(): boolean {
    return this.live === true;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.check(), this.intervalMs);
    this.timer.unref();
  }

  private async check(): Promise<void> {
    if (this.stopped) return;
    let stream: Awaited<ReturnType<ApiClient['streams']['getStreamByUserId']>>;
    try {
      stream = await this.api.streams.getStreamByUserId(this.broadcasterId);
    } catch (err) {
      log.error('stream reconciliation check failed, will retry next interval', { error: err });
      this.schedule();
      return;
    }
    const actuallyLive = stream !== null;
    if (this.live !== actuallyLive) {
      if (this.live !== null) {
        log.warn(
          `stream reconciliation: correcting stale state to ${actuallyLive ? 'online' : 'offline'}`,
          {
            actuallyLive,
          },
        );
      }
      this.live = actuallyLive;
      await this.publish(
        actuallyLive,
        stream
          ? {
              title: stream.title,
              categoryName: stream.gameName,
              startedAt: stream.startDate?.toISOString(),
            }
          : {},
      );
    }
    if (actuallyLive) {
      await this.heartbeat().catch((err) =>
        log.error('failed to refresh the live session', { error: err }),
      );
    }
    this.schedule();
  }

  private async publish(online: boolean, data: Record<string, unknown> = {}): Promise<void> {
    const draft: Draft = {
      platform: 'twitch',
      type: online ? 'stream.online' : 'stream.offline',
      source: {
        userId: this.broadcasterId,
        username: this.broadcasterUsername,
        displayName: this.broadcasterUsername,
      },
      data,
    };
    try {
      await publishEvent(this.publisher, draft);
    } catch (err) {
      log.error('failed to publish reconciled stream state', { error: err });
    }
  }
}
