/**
 * Twitch EventSub over WebSocket (wss://eventsub.wss.twitch.tv/ws). One
 * connection per streamer account: on welcome we register every Phase 3
 * subscription type via Helix, then normalize + publish every notification.
 * Twitch's own reconnect protocol (session_reconnect) and keepalive timeout
 * are both handled here — see https://dev.twitch.tv/docs/eventsub/handling-websocket-events/.
 */
import type { Redis } from 'ioredis';
import WebSocket from 'ws';
import type { TwitchApiClient } from './auth.js';
import { normalizeEventSubNotification } from './normalize.js';
import { publishEvent } from './redis.js';

const EVENTSUB_WS_URL = 'wss://eventsub.wss.twitch.tv/ws';

interface SubscriptionDef {
  type: string;
  version: string;
  condition: (broadcasterId: string, moderatorId: string) => Record<string, string>;
}

const SUBSCRIPTIONS: SubscriptionDef[] = [
  {
    type: 'channel.follow',
    version: '2',
    condition: (b, m) => ({ broadcaster_user_id: b, moderator_user_id: m }),
  },
  { type: 'channel.subscribe', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  {
    type: 'channel.subscription.gift',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  {
    type: 'channel.subscription.message',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  { type: 'channel.cheer', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'channel.raid', version: '1', condition: (b) => ({ to_broadcaster_user_id: b }) },
  {
    type: 'channel.channel_points_custom_reward_redemption.add',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  { type: 'stream.online', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'stream.offline', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'channel.ban', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  {
    type: 'channel.prediction.begin',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  {
    type: 'channel.prediction.progress',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  { type: 'channel.prediction.lock', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'channel.prediction.end', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'channel.poll.begin', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'channel.poll.progress', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  { type: 'channel.poll.end', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
  {
    type: 'channel.hype_train.begin',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  {
    type: 'channel.hype_train.progress',
    version: '1',
    condition: (b) => ({ broadcaster_user_id: b }),
  },
  { type: 'channel.hype_train.end', version: '1', condition: (b) => ({ broadcaster_user_id: b }) },
];

export class EventSubClient {
  private ws: WebSocket | null = null;
  private sessionId: string | null = null;
  private closedByUs = false;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private keepaliveTimeoutMs = 60_000;

  constructor(
    private readonly api: TwitchApiClient,
    private readonly publisher: Redis,
  ) {}

  connect(url = EVENTSUB_WS_URL): void {
    this.closedByUs = false;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.on('message', (raw) => this.handleMessage(raw.toString()));
    ws.on('close', () => {
      this.clearKeepaliveTimer();
      if (!this.closedByUs) {
        console.warn('[twitch] EventSub socket closed unexpectedly, reconnecting in 2s');
        setTimeout(() => this.connect(), 2000);
      }
    });
    ws.on('error', (err) => console.error('[twitch] EventSub socket error:', err));
  }

  disconnect(): void {
    this.closedByUs = true;
    this.clearKeepaliveTimer();
    this.ws?.close();
  }

  private clearKeepaliveTimer(): void {
    if (this.keepaliveTimer) clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }

  private resetKeepaliveTimer(): void {
    this.clearKeepaliveTimer();
    // Twitch drops the connection itself if it goes quiet, but we don't rely on that alone.
    this.keepaliveTimer = setTimeout(() => {
      console.warn('[twitch] EventSub keepalive timeout, reconnecting');
      this.ws?.close();
    }, this.keepaliveTimeoutMs * 2);
  }

  private async handleMessage(raw: string): Promise<void> {
    // biome-ignore lint/suspicious/noExplicitAny: raw EventSub message envelope, shape varies per message_type
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const messageType = msg.metadata?.message_type;

    if (messageType === 'session_welcome') {
      this.sessionId = msg.payload.session.id;
      this.keepaliveTimeoutMs = (msg.payload.session.keepalive_timeout_seconds ?? 30) * 1000;
      this.resetKeepaliveTimer();
      await this.registerSubscriptions();
      return;
    }

    if (messageType === 'session_keepalive') {
      this.resetKeepaliveTimer();
      return;
    }

    if (messageType === 'session_reconnect') {
      const reconnectUrl = msg.payload.session.reconnect_url;
      this.closedByUs = true;
      this.ws?.close();
      this.connect(reconnectUrl);
      return;
    }

    if (messageType === 'notification') {
      this.resetKeepaliveTimer();
      const subType = msg.payload.subscription.type;
      const events = normalizeEventSubNotification(subType, msg.payload.event, msg.payload);
      for (const event of events) {
        await publishEvent(this.publisher, event);
      }
      return;
    }

    if (messageType === 'revocation') {
      console.warn(
        `[twitch] EventSub subscription revoked: ${msg.payload.subscription.type} (${msg.payload.subscription.status})`,
      );
    }
  }

  private async registerSubscriptions(): Promise<void> {
    if (!this.sessionId || !this.api.userId) return;
    const moderatorId = this.api.userId;
    for (const sub of SUBSCRIPTIONS) {
      const res = await this.api.request('/eventsub/subscriptions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: sub.type,
          version: sub.version,
          condition: sub.condition(this.api.userId, moderatorId),
          transport: { method: 'websocket', session_id: this.sessionId },
        }),
      });
      if (!res.ok && res.status !== 409) {
        console.error(
          `[twitch] failed to subscribe to ${sub.type}: ${res.status} ${await res.text()}`,
        );
      }
    }
  }
}
