/**
 * Implements Phase 13's PlatformConnector interface — proves this service
 * conforms to the same contract Twitch/TikTok (and any future platform)
 * do. YouTube stays its own deployable service; this class is the
 * connect/disconnect/isConnected surface an orchestrator could drive.
 *
 * Polls platform_accounts for the streamer/bot account rather than only
 * reading them once at process boot (the original design): a streamer who
 * connects — or reconnects — their account via the Dashboard while this
 * service is already running used to get no chat polling/command dispatch
 * at all until someone thought to restart the container, with only a single
 * startup-time warning log as a clue. TikTok's connector already polls
 * platform_accounts this same way (see packages/tiktok/src/connector.ts) —
 * this mirrors that pattern instead of adding a second, different one. See
 * packages/twitch/src/connector.ts's syncAuth for the same fix applied
 * there, which shared the identical one-shot-at-boot bug.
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

const DEFAULT_CONFIG_POLL_MS = 30_000;

export interface YoutubeConnectorConfig {
  db: Database;
  redisUrl: string;
  /** How often to poll platform_accounts for a new/changed streamer or bot account. */
  configPollMs?: number;
}

export class YoutubeConnector implements PlatformConnector<YoutubeConnectorConfig> {
  private db: Database | null = null;
  private redisUrl: string | null = null;
  private publisher: Redis | null = null;
  private commandsSubscriber: Redis | null = null;
  private poller: YoutubeChatPoller | null = null;
  private banManager: BanManager | null = null;
  private accounts: GoogleAccountAuth[] = [];
  private pollTimer: NodeJS.Timeout | null = null;
  private connected = false;
  /** `${streamerUserId}:${botUserId ?? ''}` for the currently-connected session — used to tell
   * "nothing changed, skip the reconnect" apart from "a different account is now configured." */
  private currentAccountKey: string | null = null;

  async connect(config: YoutubeConnectorConfig): Promise<void> {
    this.db = config.db;
    this.redisUrl = config.redisUrl;

    await this.syncAccounts();

    this.pollTimer = setInterval(() => {
      this.syncAccounts().catch((err) => log.error('account sync failed', { error: err }));
    }, config.configPollMs ?? DEFAULT_CONFIG_POLL_MS);
    this.pollTimer.unref();
  }

  private async syncAccounts(): Promise<void> {
    if (!this.db || !this.redisUrl) return;
    const accounts = await loadGoogleAccounts(this.db);
    const streamerAuth = accounts.find((a) => a.role === 'streamer') ?? null;
    const botAuth = accounts.find((a) => a.role === 'bot') ?? null;

    if (!streamerAuth) {
      if (this.connected) {
        log.info('streamer account removed — disconnecting');
        await this.teardown();
      } else {
        log.warn(
          'no streamer platform_accounts row with a BYO OAuth client configured — connect YouTube from the Dashboard (see GET /setup). This connector stays disconnected until one is added.',
        );
      }
      this.accounts = accounts;
      this.currentAccountKey = null;
      setConnectorState('youtube', 'disconnected');
      return;
    }

    // connectedAt: signing in again with the same account gives a new token to use.
    const key = [streamerAuth, botAuth].map((a) => `${a?.externalUserId}@${a?.connectedAt}`).join();
    if (this.connected && key === this.currentAccountKey) {
      this.accounts = accounts; // token refreshes still land here — keep the row list current
      return;
    }

    setConnectorState('youtube', 'connecting');
    if (this.connected) {
      log.info('streamer/bot account changed — reconnecting');
      await this.teardown();
    }
    try {
      await this.doConnect(streamerAuth, botAuth);
      this.accounts = accounts;
      this.currentAccountKey = key;
      this.connected = true;
      setConnectorState('youtube', 'connected');
      log.info('connected: Live Chat polling + command dispatch live');
    } catch (err) {
      setConnectorState('youtube', 'error');
      log.error('failed to connect', { error: err });
    }
  }

  private async doConnect(
    streamerAuth: GoogleAccountAuth,
    botAuth: GoogleAccountAuth | null,
  ): Promise<void> {
    const redisUrl = this.redisUrl!;
    const db = this.db!;

    this.publisher = new Redis(redisUrl);
    this.commandsSubscriber = new Redis(redisUrl);

    // publishEvent now comes from @streamtool/shared (docs/develop/redis-streams.md Phase 0/1)
    // — dual-writes PUBLISH streamtool:events and XADD streamtool:events:stream, replacing this
    // connector's own inline id/timestamp-stamping closure that used to only PUBLISH.
    const publish = async (event: Omit<StreamEvent, 'id' | 'timestamp'>): Promise<void> => {
      if (!this.publisher) return;
      await publishEvent(this.publisher, event);
    };

    const banManager = new BanManager(db);
    this.banManager = banManager;
    const sendLimiter = new ChatSendLimiter();
    this.poller = new YoutubeChatPoller(streamerAuth, publish, db);

    await banManager.recoverPending(streamerAuth);
    await this.poller.start();

    const handleCommand = createCommandHandler({
      poller: this.poller,
      streamerAuth,
      botAuth,
      sendLimiter,
      banManager,
      db,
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
  }

  private async teardown(): Promise<void> {
    this.poller?.stop();
    this.poller = null;
    // Without this, a teardown → doConnect cycle (no process restart)
    // constructs a fresh BanManager whose recoverPending() reloads the same
    // still-pending youtube_timed_bans rows and re-schedules them alongside
    // this instance's still-running timers — every pending ban ends up
    // double-scheduled.
    this.banManager?.stopAll();
    this.banManager = null;
    await this.commandsSubscriber?.quit();
    await this.publisher?.quit();
    this.commandsSubscriber = null;
    this.publisher = null;
    this.connected = false;
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    await this.teardown();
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
