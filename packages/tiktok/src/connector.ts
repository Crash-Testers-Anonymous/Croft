/**
 * Implements Phase 13's PlatformConnector interface — the same
 * connect/disconnect/isConnected contract the Twitch and YouTube connectors
 * conform to. TikTok has no OAuth/webhook handshake, so "connected" here
 * means "this service is wired up and watching platform_accounts for a
 * configured @username," not that a live WebCast session is open right
 * now — that finer-grained state is exposed separately via
 * `isLiveConnected()` for the health endpoint.
 */
import type { Database } from '@streamtool/db';
import type { PlatformConnector } from '@streamtool/shared';
import { Redis } from 'ioredis';
import { ConnectionManager } from './connection-manager.js';
import { LiveConnectorAdapter } from './live-connector-adapter.js';
import { loadTikTokAccount } from './repo.js';

export interface TikTokConnectorConfig {
  db: Database;
  redisUrl: string;
  /** How often to poll Postgres for a changed/newly-configured @username. */
  configPollMs?: number;
}

const DEFAULT_CONFIG_POLL_MS = 30_000;

export class TikTokConnector implements PlatformConnector<TikTokConnectorConfig> {
  private db: Database | null = null;
  private publisher: Redis | null = null;
  private manager: ConnectionManager | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private connected = false;

  async connect(config: TikTokConnectorConfig): Promise<void> {
    this.db = config.db;
    this.publisher = new Redis(config.redisUrl);

    await this.syncConfig();
    this.pollTimer = setInterval(() => {
      this.syncConfig().catch((err) => console.error('[tiktok] config sync failed:', err));
    }, config.configPollMs ?? DEFAULT_CONFIG_POLL_MS);
    this.pollTimer.unref();

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    await this.manager?.stop();
    this.manager = null;
    await this.publisher?.quit();
    this.publisher = null;
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** Whether a live WebCast session is open right now — used by the health endpoint. */
  isLiveConnected(): boolean {
    return this.manager?.isConnected() ?? false;
  }

  private async syncConfig(): Promise<void> {
    if (!this.db || !this.publisher) return;
    const account = await loadTikTokAccount(this.db);

    if (!account) {
      if (this.manager) {
        console.log('[tiktok] platform account removed — disconnecting');
        await this.manager.stop();
        this.manager = null;
      }
      return;
    }

    if (!this.manager) {
      console.log(`[tiktok] connecting to @${account.username}`);
      this.manager = new ConnectionManager(
        new LiveConnectorAdapter(),
        this.publisher,
        account.username,
        account.sessionId,
      );
      await this.manager.start();
      return;
    }

    await this.manager.updateConfig(account.username, account.sessionId);
  }
}
