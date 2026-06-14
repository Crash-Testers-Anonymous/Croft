/**
 * Implements Phase 13's PlatformConnector interface — proves this service
 * conforms to the same contract Twitch/TikTok (and any future platform)
 * do. YouTube stays its own deployable service; this class is the
 * connect/disconnect/isConnected surface an orchestrator could drive.
 */
import type { Database } from '@streamtool/db';
import {
  COMMANDS_CHANNEL,
  createLogger,
  type OutboundCommand,
  type PlatformConnector,
  publishEvent,
  type StreamEvent,
  setConnectorState,
} from '@streamtool/shared';
import { Redis } from 'ioredis';
import { BanManager } from './ban-manager.js';
import { createCommandHandler } from './commands.js';
import { type GoogleAccountAuth, loadGoogleAccounts } from './google-auth.js';
import { YoutubeChatPoller } from './poller.js';
import { ChatSendLimiter } from './rate-limiter.js';

const log = createLogger('youtube');

export interface YoutubeConnectorConfig {
  db: Database;
  redisUrl: string;
}

export class YoutubeConnector implements PlatformConnector<YoutubeConnectorConfig> {
  private publisher: Redis | null = null;
  private commandsSubscriber: Redis | null = null;
  private poller: YoutubeChatPoller | null = null;
  private banManager: BanManager | null = null;
  private accounts: GoogleAccountAuth[] = [];
  private connected = false;

  async connect(config: YoutubeConnectorConfig): Promise<void> {
    setConnectorState('youtube', 'connecting');
    try {
      await this.doConnect(config);
      if (this.connected) {
        setConnectorState('youtube', 'connected');
      } else {
        // No streamer account configured yet — not an error, but not "connected" either.
        setConnectorState('youtube', 'disconnected');
      }
    } catch (err) {
      setConnectorState('youtube', 'error');
      throw err;
    }
  }

  private async doConnect(config: YoutubeConnectorConfig): Promise<void> {
    const { db, redisUrl } = config;

    this.accounts = await loadGoogleAccounts(db);
    const streamerAuth = this.accounts.find((a) => a.role === 'streamer') ?? null;
    const botAuth = this.accounts.find((a) => a.role === 'bot') ?? null;

    if (!streamerAuth) {
      log.warn(
        'no streamer platform_accounts row with a BYO OAuth client configured — connect YouTube from the Dashboard (see GET /setup). This connector stays disconnected until one is added.',
      );
      return;
    }

    this.publisher = new Redis(redisUrl);
    this.commandsSubscriber = new Redis(redisUrl);

    // publishEvent now comes from @streamtool/shared (docs/redis-streams-migration.md Phase 0/1)
    // — dual-writes PUBLISH streamtool:events and XADD streamtool:events:stream, replacing this
    // connector's own inline id/timestamp-stamping closure that used to only PUBLISH.
    const publish = async (event: Omit<StreamEvent, 'id' | 'timestamp'>): Promise<void> => {
      if (!this.publisher) return;
      await publishEvent(this.publisher, event);
    };

    const banManager = new BanManager(db);
    this.banManager = banManager;
    const sendLimiter = new ChatSendLimiter();
    this.poller = new YoutubeChatPoller(streamerAuth, publish);

    await banManager.recoverPending(streamerAuth);
    await this.poller.start();

    const handleCommand = createCommandHandler({
      poller: this.poller,
      streamerAuth,
      botAuth,
      sendLimiter,
      banManager,
    });

    this.commandsSubscriber.subscribe(COMMANDS_CHANNEL, (err) => {
      if (err) log.error(`failed to subscribe to ${COMMANDS_CHANNEL}`, { error: err });
    });
    this.commandsSubscriber.on('message', (channel, message) => {
      if (channel !== COMMANDS_CHANNEL) return;
      let command: OutboundCommand;
      try {
        command = JSON.parse(message) as OutboundCommand;
      } catch (err) {
        log.error('failed to parse command from Redis', { error: err });
        return;
      }
      handleCommand(command).catch((err) => {
        log.error('error handling command', { commandType: command.type, error: err });
      });
    });

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.poller?.stop();
    // Without this, a disconnect() → connect() cycle (no process restart)
    // constructs a fresh BanManager whose recoverPending() reloads the same
    // still-pending youtube_timed_bans rows and re-schedules them alongside
    // this instance's still-running timers — every pending ban ends up
    // double-scheduled.
    this.banManager?.stopAll();
    this.banManager = null;
    await this.commandsSubscriber?.quit();
    await this.publisher?.quit();
    this.connected = false;
    setConnectorState('youtube', 'disconnected');
  }

  isConnected(): boolean {
    return this.connected;
  }

  get accountRoles(): Array<'streamer' | 'bot'> {
    return this.accounts.map((a) => a.role);
  }

  get isLive(): boolean {
    return this.poller?.isLive ?? false;
  }

  get liveChatId(): string | null {
    return this.poller?.currentLiveChatId ?? null;
  }
}
