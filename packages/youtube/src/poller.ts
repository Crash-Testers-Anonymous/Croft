/**
 * Owns Live Chat polling for the streamer's active broadcast: detects the
 * broadcast on connect, polls messages at an adaptive interval, re-detects
 * when the liveChatId invalidates (stream ended / new broadcast started),
 * and emits stream.online/offline transitions.
 */
import type { StreamEvent } from '@streamtool/shared';
import { POLL_INTERVAL_MS_DEFAULT, POLL_INTERVAL_MS_MAX } from './config.js';
import { mapLiveChatMessageToEvent, streamOfflineEvent, streamOnlineEvent } from './events.js';
import type { GoogleAccountAuth } from './googleAuth.js';
import { AdaptivePoller, sleep } from './quota.js';
import {
  findActiveBroadcast,
  isChatEndedError,
  isQuotaError,
  listLiveChatMessages,
} from './youtubeApi.js';

type PublishFn = (event: Omit<StreamEvent, 'id' | 'timestamp'>) => Promise<void>;

export class YoutubeChatPoller {
  private liveChatId: string | null = null;
  private broadcastId: string | null = null;
  private pageToken: string | undefined;
  private stopped = true;
  private live = false;
  private readonly adaptive = new AdaptivePoller(POLL_INTERVAL_MS_DEFAULT, POLL_INTERVAL_MS_MAX);

  constructor(
    private readonly auth: GoogleAccountAuth,
    private readonly publish: PublishFn,
  ) {}

  get currentLiveChatId(): string | null {
    return this.liveChatId;
  }

  get currentBroadcastId(): string | null {
    return this.broadcastId;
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
        if (!this.liveChatId) {
          await this.detectBroadcast();
          if (!this.liveChatId) {
            await sleep(this.adaptive.nextInterval());
            continue;
          }
        }

        const token = await this.auth.getAccessToken();
        const page = await listLiveChatMessages(token, this.liveChatId, this.pageToken);
        this.pageToken = page.nextPageToken;
        this.adaptive.onSuccess();

        for (const item of page.items) {
          if (item.snippet?.type === 'chatEndedEvent') {
            await this.handleStreamOffline();
            continue;
          }
          const event = mapLiveChatMessageToEvent(item);
          if (event) await this.publish(event);
        }

        await sleep(this.adaptive.nextInterval(page.pollingIntervalMillis));
      } catch (err) {
        if (isQuotaError(err)) {
          this.adaptive.onQuotaWarning();
          console.warn(`[youtube] quota/rate warning, backing off: ${(err as Error).message}`);
        } else if (isChatEndedError(err)) {
          await this.handleStreamOffline();
        } else {
          console.error('[youtube] poll error:', err);
        }
        await sleep(this.adaptive.nextInterval());
      }
    }
  }

  private async detectBroadcast(): Promise<void> {
    const token = await this.auth.getAccessToken();
    const broadcast = await findActiveBroadcast(token);
    if (!broadcast) return;
    this.broadcastId = broadcast.id;
    this.liveChatId = broadcast.liveChatId;
    this.pageToken = undefined;
    if (!this.live) {
      this.live = true;
      await this.publish(streamOnlineEvent());
    }
  }

  private async handleStreamOffline(): Promise<void> {
    if (this.live) {
      this.live = false;
      await this.publish(streamOfflineEvent());
    }
    this.liveChatId = null;
    this.broadcastId = null;
    this.pageToken = undefined;
  }
}
