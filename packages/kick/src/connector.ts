/**
 * Implements PlatformConnector, matching twitch/youtube/tiktok's own connector.ts shape (see
 * twitch/connector.ts's header comment for why this exists as a distinct class rather than
 * inlined into index.ts). Polls platform_accounts for the streamer account rather than only
 * reading it once at boot — same reasoning as twitch's connector: a streamer connecting Kick via
 * the Dashboard while this service is already running should not require a restart.
 *
 * Unlike Twitch (persistent EventSub WebSocket) or TikTok (persistent WebCast connection), Kick
 * delivers events via inbound webhook POSTs handled entirely in http.ts — this connector's job on
 * the inbound side is limited to re-asserting the webhook event subscription with Kick's API
 * whenever the connected account changes (api.ts's subscribeToWebhookEvents), since a stale
 * subscription tied to an old/rotated token may otherwise silently stop delivering. On the
 * outbound side it owns the Redis command-dispatch subscription (commands.ts), same as every
 * other platform connector.
 */
import { type Database, touchStreamSession } from '@streamtool/db';
import type { PlatformConnector } from '@streamtool/shared';
import { createLogger, setConnectorState } from '@streamtool/shared';
import { Redis } from 'ioredis';
import { isChannelLive, subscribeToWebhookEvents } from './api.js';
import { type KickAccount, loadKickAccounts } from './auth.js';
import { type CommandDeps, subscribeToCommands } from './commands.js';

const log = createLogger('kick');

const DEFAULT_CONFIG_POLL_MS = 30_000;

// UNVERIFIED: exact event name strings — mirrors the case labels normalize.ts's caller (http.ts)
// switches on, which are themselves an unconfirmed guess at Kick's documented event catalog.
const WEBHOOK_EVENT_NAMES = [
  'chat.message.sent',
  'channel.followed',
  'channel.subscription.new',
  'channel.subscription.renewal',
  'channel.subscription.gifts',
  'moderation.banned',
  'livestream.status.updated',
];

// Well inside SESSION_STALE_MS (30 minutes).
const HEARTBEAT_MS = 3 * 60_000;

export interface KickConnectorConfig {
  db: Database;
  redisUrl: string;
  configPollMs?: number;
  /** Notified with the live streamer account (or null when disconnected) every time syncAuth
   * resolves — lets index.ts's HTTP readiness check and any future account-scoped route stay in
   * sync without polling Postgres a second time itself. */
  onAuthChange?: (account: KickAccount | null) => void;
}

/** Keeps the Kick stream session fresh while Kick says the channel is live. */
export async function heartbeat(db: Database, streamer: KickAccount): Promise<void> {
  if (await isChannelLive(db, streamer)) await touchStreamSession(db, 'kick');
}

/** Changes whenever either account is (re)connected, so the new token is picked up. */
export function kickSessionKey(streamer: KickAccount, bot: KickAccount | null): string {
  return [streamer.id, streamer.connectedAt?.getTime(), bot?.id, bot?.connectedAt?.getTime()].join(
    ':',
  );
}

export class KickConnector implements PlatformConnector<KickConnectorConfig> {
  private db: Database | null = null;
  private redisUrl: string | null = null;
  private onAuthChange: ((account: KickAccount | null) => void) | null = null;
  private subscriber: Redis | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private connected = false;
  private currentAccountKey: string | null = null;

  async connect(config: KickConnectorConfig): Promise<void> {
    this.db = config.db;
    this.redisUrl = config.redisUrl;
    this.onAuthChange = config.onAuthChange ?? null;

    await this.syncAuth();

    this.pollTimer = setInterval(() => {
      this.syncAuth().catch((err) => log.error('account sync failed', { error: err }));
    }, config.configPollMs ?? DEFAULT_CONFIG_POLL_MS);
    this.pollTimer.unref();
  }

  private async syncAuth(): Promise<void> {
    if (!this.db || !this.redisUrl) return;
    const accounts = await loadKickAccounts(this.db);
    const streamer = accounts.find((a) => a.role === 'streamer') ?? null;
    const bot = accounts.find((a) => a.role === 'bot') ?? null;
    this.onAuthChange?.(streamer);

    if (!streamer) {
      if (this.connected) {
        log.warn('streamer account disconnected — tearing down command dispatch');
        await this.teardown();
      } else {
        log.warn(
          'no streamer account connected yet — connect one via the Dashboard. HTTP webhook receiver still serving.',
        );
      }
      this.currentAccountKey = null;
      setConnectorState('kick', 'disconnected');
      return;
    }

    const key = kickSessionKey(streamer, bot);
    if (this.connected && key === this.currentAccountKey) return; // unchanged — most polls land here

    setConnectorState('kick', 'connecting');
    if (this.connected) {
      log.info('streamer/bot account changed — reconnecting');
      await this.teardown();
    }
    try {
      await this.doConnect(streamer, bot);
      this.currentAccountKey = key;
      this.connected = true;
      setConnectorState('kick', 'connected');
      log.info('connected: webhook subscription + command dispatch live');
    } catch (err) {
      setConnectorState('kick', 'error');
      log.error('failed to connect', { error: err });
    }
  }

  private async doConnect(streamer: KickAccount, bot: KickAccount | null): Promise<void> {
    if (!streamer.externalUserId) {
      throw new Error(
        '[kick] streamer account has no external user id on record — reconnect it via the Dashboard',
      );
    }
    const db = this.db!;
    const redisUrl = this.redisUrl!;

    await subscribeToWebhookEvents(db, streamer, WEBHOOK_EVENT_NAMES);

    this.subscriber = new Redis(redisUrl);
    const commandDeps: CommandDeps = {
      db,
      broadcasterUserId: streamer.externalUserId,
      account: bot ?? streamer,
      streamer,
    };
    subscribeToCommands(this.subscriber, commandDeps);

    const beat = () =>
      heartbeat(db, streamer).catch((err) =>
        log.warn('could not check whether the channel is live', { error: err }),
      );
    this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
    this.heartbeatTimer.unref();
  }

  private async teardown(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    await this.subscriber?.quit();
    this.subscriber = null;
    this.connected = false;
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    await this.teardown();
    setConnectorState('kick', 'disconnected');
  }

  isConnected(): boolean {
    return this.connected;
  }
}
