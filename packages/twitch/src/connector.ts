/**
 * Implements Phase 13's PlatformConnector interface — proves this service
 * conforms to the same contract YouTube/TikTok (and any future platform)
 * will. Twitch stays its own deployable service; this class is the
 * connect/disconnect/isConnected surface an orchestrator could drive.
 */
import type { Database } from '@streamtool/db';
import type { PlatformConnector } from '@streamtool/shared';
import { setConnectorState } from '@streamtool/shared';
import { ApiClient } from '@twurple/api';
import { Redis } from 'ioredis';
import { buildAuth } from './auth.js';
import { TwitchChatClient } from './chat.js';
import { type CommandDeps, subscribeToCommands } from './commands.js';
import { EventSubClient } from './eventsub.js';

export interface TwitchConnectorConfig {
  db: Database;
  redisUrl: string;
}

export class TwitchConnector implements PlatformConnector<TwitchConnectorConfig> {
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private eventSub: EventSubClient | null = null;
  private chat: TwitchChatClient | null = null;
  private connected = false;

  async connect(config: TwitchConnectorConfig): Promise<void> {
    setConnectorState('twitch', 'connecting');
    try {
      await this.doConnect(config);
      setConnectorState('twitch', 'connected');
    } catch (err) {
      setConnectorState('twitch', 'error');
      throw err;
    }
  }

  private async doConnect(config: TwitchConnectorConfig): Promise<void> {
    const { db, redisUrl } = config;

    const auth = await buildAuth(db);
    if (!auth) {
      throw new Error(
        '[twitch] no streamer account configured — connect one via the Dashboard first',
      );
    }
    if (!auth.streamerUsername) {
      throw new Error(
        '[twitch] streamer account has no username on record — reconnect it via the Dashboard',
      );
    }
    const apiClient = new ApiClient({ authProvider: auth.authProvider });
    const moderatorId = auth.botUserId ?? auth.streamerUserId;

    this.publisher = new Redis(redisUrl);
    this.subscriber = new Redis(redisUrl);

    this.eventSub = new EventSubClient(apiClient, this.publisher, auth.streamerUserId, moderatorId);
    this.eventSub.connect();

    // The streamer is always a mod of their own channel; a separate bot account's mod
    // status has to be checked — claiming isAlwaysMod incorrectly would make Twurple skip
    // the standard rate limit and get the bot flagged/throttled by Twitch, which is exactly
    // what this connector is supposed to prevent.
    const isAlwaysMod = auth.botUserId
      ? await apiClient.moderation.checkUserMod(auth.streamerUserId, auth.botUserId)
      : true;

    this.chat = new TwitchChatClient({
      authProvider: auth.authProvider,
      channelLogin: auth.streamerUsername,
      publisher: this.publisher,
      isAlwaysMod,
      botLevel: auth.botUserId ? 'known' : 'none',
    });
    this.chat.connect();

    const commandDeps: CommandDeps = {
      broadcasterId: auth.streamerUserId,
      moderatorId,
      api: apiClient,
      chat: this.chat,
    };
    subscribeToCommands(this.subscriber, commandDeps);

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.eventSub?.disconnect();
    this.chat?.disconnect();
    await this.subscriber?.quit();
    await this.publisher?.quit();
    this.connected = false;
    setConnectorState('twitch', 'disconnected');
  }

  isConnected(): boolean {
    return this.connected;
  }
}
