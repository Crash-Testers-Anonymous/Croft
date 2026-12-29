/**
 * Implements Phase 13's PlatformConnector interface — proves this service
 * conforms to the same contract YouTube/TikTok (and any future platform)
 * will. Twitch stays its own deployable service; this class is the
 * connect/disconnect/isConnected surface an orchestrator could drive.
 *
 * Polls platform_accounts for the streamer/bot account rather than only
 * reading them once at process boot (the original design): a streamer who
 * connects — or reconnects — their account via the Dashboard while this
 * service is already running used to get no chat/EventSub session at all
 * until someone thought to restart the container, with only a single
 * startup-time warning log as a clue. TikTok's connector already polls
 * platform_accounts this same way (see packages/tiktok/src/connector.ts);
 * this mirrors that pattern instead of adding a second, different mechanism.
 */
import type { Database } from '@streamtool/db';
import { touchStreamSession } from '@streamtool/db';
import type { PlatformConnector } from '@streamtool/shared';
import { createLogger, setConnectorState } from '@streamtool/shared';
import { ApiClient } from '@twurple/api';
import { Redis } from 'ioredis';
import { buildAuth, type TwitchAuth } from './auth.js';
import { TwitchChatClient } from './chat.js';
import { CHATTERS_SCOPE, ChattersPoller } from './chatters.js';
import { type CommandDeps, subscribeToCommands } from './commands.js';
import { EventSubClient } from './eventsub.js';
import { GuestChannels } from './guests.js';
import { StreamReconciler } from './reconcile.js';
import { syncGrantedScopes } from './scopes.js';

const log = createLogger('twitch');

const DEFAULT_CONFIG_POLL_MS = 30_000;

export interface TwitchConnectorConfig {
  db: Database;
  redisUrl: string;
  /** How often to poll platform_accounts for a new/changed streamer or bot account. */
  configPollMs?: number;
  /** Notified with the live auth (or null when disconnected) every time syncAuth resolves — lets
   * a caller (index.ts's HTTP app) keep its own ApiClient/broadcasterId in sync without polling
   * Postgres a second time itself. */
  onAuthChange?: (auth: TwitchAuth | null) => void;
}

export class TwitchConnector implements PlatformConnector<TwitchConnectorConfig> {
  private db: Database | null = null;
  private redisUrl: string | null = null;
  private onAuthChange: ((auth: TwitchAuth | null) => void) | null = null;
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private eventSub: EventSubClient | null = null;
  private reconciler: StreamReconciler | null = null;
  private chat: TwitchChatClient | null = null;
  private guests: GuestChannels | null = null;
  private chatters: ChattersPoller | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private connected = false;
  /** TwitchAuth.sessionKey of the connected session — tells "nothing changed, skip the
   * reconnect" apart from "an account was changed or reconnected." */
  private currentAccountKey: string | null = null;

  async connect(config: TwitchConnectorConfig): Promise<void> {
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
    const auth = await buildAuth(this.db);
    this.onAuthChange?.(auth);

    if (!auth) {
      if (this.connected) {
        log.warn('streamer account disconnected — tearing down chat/EventSub');
        await this.teardown();
      } else {
        log.warn(
          'no streamer account connected yet — connect one via the Dashboard. HTTP API still serving.',
        );
      }
      this.currentAccountKey = null;
      setConnectorState('twitch', 'disconnected');
      return;
    }

    const key = auth.sessionKey;
    if (this.connected && key === this.currentAccountKey) return; // unchanged — most polls land here

    setConnectorState('twitch', 'connecting');
    if (this.connected) {
      log.info('streamer/bot account changed — reconnecting');
      await this.teardown();
    }
    try {
      await this.doConnect(auth);
      this.currentAccountKey = key;
      this.connected = true;
      setConnectorState('twitch', 'connected');
      log.info('connected: EventSub + chat + command dispatch live');
    } catch (err) {
      log.error('failed to connect', { error: err });
      // The next poll tries again, so what was already started must not keep running beside it.
      await this.teardown();
      setConnectorState('twitch', 'error');
    }
  }

  private async doConnect(auth: TwitchAuth): Promise<void> {
    if (!auth.streamerUsername) {
      throw new Error(
        '[twitch] streamer account has no username on record — reconnect it via the Dashboard',
      );
    }
    const redisUrl = this.redisUrl!;
    const apiClient = new ApiClient({ authProvider: auth.authProvider });
    const moderatorId = auth.botUserId ?? auth.streamerUserId;

    this.publisher = new Redis(redisUrl);
    this.subscriber = new Redis(redisUrl);

    const hasScope = await syncGrantedScopes(this.db!, auth);
    this.eventSub = new EventSubClient(
      apiClient,
      this.publisher,
      auth.streamerUserId,
      moderatorId,
      hasScope,
    );
    this.eventSub.connect();

    this.reconciler = new StreamReconciler(
      apiClient,
      this.publisher,
      auth.streamerUserId,
      auth.streamerUsername,
      undefined,
      () => touchStreamSession(this.db!, 'twitch'),
    );
    this.reconciler.start();

    if (hasScope(CHATTERS_SCOPE)) {
      const reconciler = this.reconciler;
      this.chatters = new ChattersPoller(
        this.db!,
        apiClient,
        auth.streamerUserId,
        moderatorId,
        () => reconciler.isLive(),
      );
      this.chatters.start();
    }

    // The streamer is always a mod of their own channel; a separate bot account's mod
    // status has to be checked — claiming isAlwaysMod incorrectly would make Twurple skip
    // the standard rate limit and get the bot flagged/throttled by Twitch, which is exactly
    // what this connector is supposed to prevent. A refused check must not stop chat: it only
    // means the standard rate limit stays on.
    const isAlwaysMod = auth.botUserId
      ? await apiClient.moderation
          .checkUserMod(auth.streamerUserId, auth.botUserId)
          .catch((error) => {
            log.warn('could not check whether the bot is a moderator', { error });
            return false;
          })
      : true;

    this.chat = new TwitchChatClient({
      authProvider: auth.authProvider,
      channelLogin: auth.streamerUsername,
      publisher: this.publisher,
      isAlwaysMod,
      botLevel: auth.botUserId ? 'known' : 'none',
    });
    this.chat.connect();

    this.guests = new GuestChannels(this.db!, this.publisher, auth.authProvider);
    this.guests.start();

    const commandDeps: CommandDeps = {
      db: this.db ?? undefined,
      broadcasterId: auth.streamerUserId,
      moderatorId,
      api: apiClient,
      chat: this.chat,
      publisher: this.publisher,
      guests: this.guests,
      redis: this.publisher,
      hasScope,
    };
    subscribeToCommands(this.subscriber, commandDeps);
  }

  private async teardown(): Promise<void> {
    this.eventSub?.disconnect();
    this.reconciler?.stop();
    this.chatters?.stop();
    this.chatters = null;
    this.chat?.disconnect();
    this.guests?.stop();
    await this.subscriber?.quit();
    await this.publisher?.quit();
    this.eventSub = null;
    this.reconciler = null;
    this.chat = null;
    this.guests = null;
    this.subscriber = null;
    this.publisher = null;
    this.connected = false;
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    await this.teardown();
    setConnectorState('twitch', 'disconnected');
  }

  isConnected(): boolean {
    return this.connected;
  }
}
