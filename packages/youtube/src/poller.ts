/**
 * Owns Live Chat polling for the streamer's active broadcast(s): detects all
 * active broadcasts on connect, polls messages for each active stream at an
 * adaptive interval, handles broadcasts starting/ending mid-session,
 * updates dashboard settings with active broadcast info, and emits stream.online/offline transitions.
 */
import { type Database, touchStreamSession } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { POLL_INTERVAL_MS_DEFAULT, POLL_INTERVAL_MS_MAX } from './config.js';
import { mapLiveChatMessageToEvent, streamOfflineEvent, streamOnlineEvent } from './events.js';
import type { GoogleAccountAuth } from './google-auth.js';
import { AdaptivePoller, sleep } from './quota.js';
import { updateActiveBroadcastsInSettings } from './repo.js';
import {
  type ActiveBroadcast,
  findActiveBroadcasts,
  isChatEndedError,
  isQuotaError,
  listLiveChatMessages,
} from './youtube-api.js';

const log = createLogger('youtube');

type PublishFn = (event: Omit<StreamEvent, 'id' | 'timestamp'>) => Promise<void>;

interface ManagedBroadcast extends ActiveBroadcast {
  pageToken?: string;
}

export class YoutubeChatPoller {
  private activeBroadcasts = new Map<string, ManagedBroadcast>();
  private stopped = true;
  private live = false;
  private readonly adaptive = new AdaptivePoller(POLL_INTERVAL_MS_DEFAULT, POLL_INTERVAL_MS_MAX);

  constructor(
    private readonly auth: GoogleAccountAuth,
    private readonly publish: PublishFn,
    private readonly db?: Database,
  ) {}

  get currentLiveChatId(): string | null {
    return Array.from(this.activeBroadcasts.values())[0]?.liveChatId ?? null;
  }

  get currentBroadcastId(): string | null {
    return Array.from(this.activeBroadcasts.keys())[0] ?? null;
  }

  get currentLiveChatIds(): string[] {
    return Array.from(this.activeBroadcasts.values()).map((b) => b.liveChatId);
  }

  get currentBroadcastIds(): string[] {
    return Array.from(this.activeBroadcasts.keys());
  }

  get activeBroadcastsList(): ActiveBroadcast[] {
    return Array.from(this.activeBroadcasts.values()).map(({ id, liveChatId, title }) => ({
      id,
      liveChatId,
      title,
    }));
  }

  get isLive(): boolean {
    return this.live;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.detectBroadcasts();

        if (this.activeBroadcasts.size === 0) {
          await sleep(this.adaptive.nextInterval());
          continue;
        }

        let maxPollingInterval = POLL_INTERVAL_MS_DEFAULT;

        for (const [id, broadcast] of Array.from(this.activeBroadcasts.entries())) {
          try {
            const page = await listLiveChatMessages(
              this.auth.youtube,
              broadcast.liveChatId,
              broadcast.pageToken,
            );
            broadcast.pageToken = page.nextPageToken;
            if (page.pollingIntervalMillis > maxPollingInterval) {
              maxPollingInterval = page.pollingIntervalMillis;
            }

            for (const item of page.items) {
              if (item.snippet?.type === 'chatEndedEvent') {
                await this.removeBroadcast(id);
                continue;
              }
              const event = mapLiveChatMessageToEvent(item, {
                liveChatId: broadcast.liveChatId,
                broadcastId: broadcast.id,
              });
              if (event) await this.publish(event);
            }
          } catch (err) {
            if (isQuotaError(err)) {
              this.adaptive.onQuotaWarning();
              log.warn('quota/rate warning, backing off', { error: (err as Error).message });
            } else if (isChatEndedError(err)) {
              await this.removeBroadcast(id);
            } else {
              log.error('poll error for broadcast', {
                broadcastId: id,
                error: err instanceof Error ? err.message : err,
              });
            }
          }
        }

        this.adaptive.onSuccess();
        await sleep(this.adaptive.nextInterval(maxPollingInterval));
      } catch (err) {
        log.error('poller loop error', { error: err instanceof Error ? err.message : err });
        await sleep(this.adaptive.nextInterval());
      }
    }
  }

  private async detectBroadcasts(): Promise<void> {
    const broadcasts = await findActiveBroadcasts(this.auth.youtube);
    const newMap = new Map<string, ActiveBroadcast>();
    for (const b of broadcasts) {
      newMap.set(b.id, b);
    }

    let changed = false;

    // Remove ended broadcasts
    for (const id of Array.from(this.activeBroadcasts.keys())) {
      if (!newMap.has(id)) {
        this.activeBroadcasts.delete(id);
        changed = true;
      }
    }

    // Add new broadcasts or update info
    for (const [id, b] of newMap.entries()) {
      const existing = this.activeBroadcasts.get(id);
      if (!existing) {
        this.activeBroadcasts.set(id, { ...b });
        changed = true;
      } else {
        existing.title = b.title;
        existing.liveChatId = b.liveChatId;
      }
    }

    const isNowLive = this.activeBroadcasts.size > 0;
    if (isNowLive && this.db) {
      await touchStreamSession(this.db, 'youtube').catch((err) =>
        log.error('failed to refresh the live session', { error: err }),
      );
    }
    if (!this.live && isNowLive) {
      this.live = true;
      await this.publish(streamOnlineEvent(broadcasts[0]));
      changed = true;
    } else if (this.live && !isNowLive) {
      this.live = false;
      await this.publish(streamOfflineEvent());
      changed = true;
    }

    if (changed && this.db) {
      try {
        await updateActiveBroadcastsInSettings(this.db, this.activeBroadcastsList);
      } catch (err) {
        log.error('failed to update active broadcasts in dashboard settings', { error: err });
      }
    }
  }

  private async removeBroadcast(id: string): Promise<void> {
    if (this.activeBroadcasts.delete(id)) {
      if (this.activeBroadcasts.size === 0 && this.live) {
        this.live = false;
        await this.publish(streamOfflineEvent());
      }
      if (this.db) {
        try {
          await updateActiveBroadcastsInSettings(this.db, this.activeBroadcastsList);
        } catch (err) {
          log.error('failed to update active broadcasts in dashboard settings', { error: err });
        }
      }
    }
  }
}
