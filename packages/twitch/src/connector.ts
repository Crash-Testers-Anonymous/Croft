/**
 * Implements Phase 13's PlatformConnector interface — proves this service
 * conforms to the same contract YouTube/TikTok (and any future platform)
 * will. Twitch stays its own deployable service; this class is the
 * connect/disconnect/isConnected surface an orchestrator could drive.
 */
import type { Database } from '@streamtool/db';
import type { PlatformConnector } from '@streamtool/shared';
import { Redis } from 'ioredis';
import { createApiClient, loadAccount, type TwitchApiClient } from './auth.js';
import { TwitchChatClient } from './chat.js';
import { type CommandDeps, subscribeToCommands } from './commands.js';
import { EventSubClient } from './eventsub.js';
import { ChatRateLimiter } from './ratelimiter.js';

export interface TwitchConnectorConfig {
  db: Database;
  redisUrl: string;
}

/** Verified bots / mods get Twitch's higher chat rate limit; adjust via config once that status is known. */
const NORMAL_CHAT_CAPACITY = 20;
const MOD_CHAT_CAPACITY = 100;

export class TwitchConnector implements PlatformConnector<TwitchConnectorConfig> {
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private eventSub: EventSubClient | null = null;
  private chat: TwitchChatClient | null = null;
  private rateLimiter: ChatRateLimiter | null = null;
  private connected = false;

  async connect(config: TwitchConnectorConfig): Promise<void> {
    const { db, redisUrl } = config;

    const streamerAccount = await loadAccount(db, 'streamer');
    if (!streamerAccount?.externalUserId) {
      throw new Error(
        '[twitch] no streamer account configured — connect one via the Dashboard first',
      );
    }
    const streamerApi = await createApiClient(db, 'streamer');
    const botApi = (await createApiClient(db, 'bot')) ?? streamerApi;
    if (!streamerApi) throw new Error('[twitch] failed to build streamer API client');

    this.publisher = new Redis(redisUrl);
    this.subscriber = new Redis(redisUrl);

    this.eventSub = new EventSubClient(streamerApi, this.publisher);
    this.eventSub.connect();

    const chatAccount = (await loadAccount(db, 'bot')) ?? streamerAccount;
    this.chat = new TwitchChatClient(chatAccount, streamerAccount.username ?? '', this.publisher);
    this.chat.connect();

    this.rateLimiter = new ChatRateLimiter(
      (text) => this.chat?.sendRaw(text),
      NORMAL_CHAT_CAPACITY,
    );
    // Bot account modded in its own channel qualifies for the higher bucket immediately.
    if (botApi !== streamerApi) this.rateLimiter.setCapacity(MOD_CHAT_CAPACITY);

    const commandDeps: CommandDeps = {
      broadcasterId: streamerAccount.externalUserId,
      streamerApi,
      modApi: botApi as TwitchApiClient,
      rateLimiter: this.rateLimiter,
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
  }

  isConnected(): boolean {
    return this.connected;
  }
}
