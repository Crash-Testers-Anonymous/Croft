/**
 * BYO Twitch Developer app auth (Phase 1/3 requirement). The streamer enters
 * their own app's Client ID/Secret via the Dashboard; that — and every
 * access/refresh token — is stored encrypted in platform_accounts and only
 * ever decrypted in-process here. Nothing Twitch-specific is baked into the
 * codebase itself.
 */

import { type Database, schema } from '@streamtool/db';
import { decryptSecret, encryptSecret } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';

const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';

export type AccountRole = 'streamer' | 'bot';

export interface TwitchAccount {
  role: AccountRole;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  externalUserId: string | null;
  username: string | null;
}

/** Loads and decrypts a platform_accounts row for 'twitch'. Returns null if not yet connected. */
export async function loadAccount(db: Database, role: AccountRole): Promise<TwitchAccount | null> {
  const [row] = await db
    .select()
    .from(schema.platformAccounts)
    .where(
      and(eq(schema.platformAccounts.platform, 'twitch'), eq(schema.platformAccounts.role, role)),
    )
    .limit(1);

  if (!row?.oauthClientId || !row.oauthClientSecret || !row.accessToken || !row.refreshToken) {
    return null;
  }

  return {
    role,
    clientId: decryptSecret(row.oauthClientId),
    clientSecret: decryptSecret(row.oauthClientSecret),
    accessToken: decryptSecret(row.accessToken),
    refreshToken: decryptSecret(row.refreshToken),
    externalUserId: row.externalUserId,
    username: row.username,
  };
}

interface RefreshResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string[];
  token_type: string;
}

/** Refreshes against Twitch's own token endpoint using the streamer's own client id/secret — no third-party relay. */
export async function refreshAccessToken(
  db: Database,
  account: TwitchAccount,
): Promise<TwitchAccount> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: account.refreshToken,
    client_id: account.clientId,
    client_secret: account.clientSecret,
  });

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    throw new Error(
      `[twitch] token refresh failed for ${account.role}: ${res.status} ${await res.text()}`,
    );
  }
  const data = (await res.json()) as RefreshResponse;

  await db
    .update(schema.platformAccounts)
    .set({
      accessToken: encryptSecret(data.access_token),
      refreshToken: encryptSecret(data.refresh_token),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.platformAccounts.platform, 'twitch'),
        eq(schema.platformAccounts.role, account.role),
      ),
    );

  return { ...account, accessToken: data.access_token, refreshToken: data.refresh_token };
}

/**
 * Wraps fetch to Twitch's Helix/IRC-adjacent APIs: attaches Client-Id + Bearer,
 * and transparently refreshes + retries once on a 401 (expired access token).
 */
export class TwitchApiClient {
  private account: TwitchAccount;

  constructor(
    private readonly db: Database,
    account: TwitchAccount,
  ) {
    this.account = account;
  }

  get userId(): string | null {
    return this.account.externalUserId;
  }

  get username(): string | null {
    return this.account.username;
  }

  get clientId(): string {
    return this.account.clientId;
  }

  get accessToken(): string {
    return this.account.accessToken;
  }

  async request(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const res = await fetch(`https://api.twitch.tv/helix${path}`, {
      ...init,
      headers: {
        ...init.headers,
        'Client-Id': this.account.clientId,
        Authorization: `Bearer ${this.account.accessToken}`,
      },
    });
    if (res.status === 401 && retry) {
      this.account = await refreshAccessToken(this.db, this.account);
      return this.request(path, init, false);
    }
    return res;
  }
}

export async function createApiClient(
  db: Database,
  role: AccountRole,
): Promise<TwitchApiClient | null> {
  const account = await loadAccount(db, role);
  if (!account) return null;
  return new TwitchApiClient(db, account);
}
