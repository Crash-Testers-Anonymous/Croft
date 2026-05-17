/**
 * OAuth 2.0 against the streamer's OWN Google Cloud project — never a client
 * id/secret shared across installs. See platform_accounts.oauth_client_id/
 * oauth_client_secret (Phase 1 schema) and packages/youtube's SETUP.md for
 * why this is the whole reason this project exists instead of Streamer.bot.
 */
import type { Database } from '@streamtool/db';
import { decryptSecret, encryptSecret } from '@streamtool/shared';
import * as repo from './repo.js';

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

export interface YoutubeAccountConfig {
  id: number;
  role: 'streamer' | 'bot';
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  externalUserId: string | null;
  username: string | null;
}

export class GoogleAccountAuth {
  private accessToken: string | null = null;
  private expiresAt = 0;
  private refreshing: Promise<string> | null = null;

  constructor(
    private readonly db: Database,
    private readonly account: YoutubeAccountConfig,
  ) {}

  get id(): number {
    return this.account.id;
  }

  get role(): 'streamer' | 'bot' {
    return this.account.role;
  }

  get label(): string {
    return this.account.username ?? `youtube:${this.account.role}`;
  }

  async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.accessToken && now < this.expiresAt - 30_000) {
      return this.accessToken;
    }
    // Coalesce concurrent callers (e.g. a poll tick and an outbound command
    // firing at the same moment) into a single refresh request.
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.account.clientId,
      client_secret: this.account.clientSecret,
      refresh_token: this.account.refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `[youtube] token refresh failed for ${this.label} (${res.status}): ${text}. ` +
          'Check the BYO Google Cloud OAuth client id/secret and refresh token entered in the Dashboard.',
      );
    }
    const json = (await res.json()) as {
      access_token: string;
      expires_in: number;
      refresh_token?: string;
    };
    this.accessToken = json.access_token;
    this.expiresAt = Date.now() + json.expires_in * 1000;
    await repo.updateAccountTokens(this.db, this.account.id, {
      accessToken: encryptSecret(json.access_token),
      refreshToken: json.refresh_token ? encryptSecret(json.refresh_token) : undefined,
    });
    if (json.refresh_token) this.account.refreshToken = json.refresh_token;
    return this.accessToken;
  }
}

/** Loads every configured youtube platform_accounts row, decrypting its BYO OAuth credentials. */
export async function loadGoogleAccounts(db: Database): Promise<GoogleAccountAuth[]> {
  const rows = await repo.loadYoutubeAccounts(db);
  const accounts: GoogleAccountAuth[] = [];
  for (const row of rows) {
    if (!row.oauthClientId || !row.oauthClientSecret || !row.refreshToken) {
      console.warn(
        `[youtube] skipping platform_accounts#${row.id} (role=${row.role}) — missing BYO OAuth ` +
          'client id/secret or refresh token. Connect this account from the Dashboard.',
      );
      continue;
    }
    accounts.push(
      new GoogleAccountAuth(db, {
        id: row.id,
        role: row.role === 'bot' ? 'bot' : 'streamer',
        clientId: decryptSecret(row.oauthClientId),
        clientSecret: decryptSecret(row.oauthClientSecret),
        refreshToken: decryptSecret(row.refreshToken),
        externalUserId: row.externalUserId,
        username: row.username,
      }),
    );
  }
  return accounts;
}
