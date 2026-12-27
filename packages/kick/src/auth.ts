/**
 * BYO Kick Developer app auth, mirroring packages/twitch/src/auth.ts and
 * packages/youtube/src/google-auth.ts's own doc comments: the streamer enters their own app's
 * Client ID/Secret via the Dashboard's Platforms page; that — and every access/refresh token —
 * is stored encrypted in platform_accounts and only ever decrypted in-process here. Nothing
 * Kick-specific is baked into the codebase beyond this package.
 *
 * UNVERIFIED AGAINST A LIVE KICK ACCOUNT — same caveat the previous packages/integrations/src/
 * integrations/kick.ts (webhook-only) module carried, now inherited by this full platform
 * service: https://id.kick.com/oauth/token as the token/refresh endpoint is Kick's documented
 * OAuth 2.1 endpoint (docs.kick.com), but has not been exercised against a real Kick Developer
 * app from this environment. Confirm before relying on this in production — specifically that
 * the token endpoint accepts a plain `grant_type=refresh_token` POST the same way Twitch/Google
 * do (Kick's docs describe PKCE for the authorization-code leg, which the Dashboard's connect
 * flow — packages/dashboard/lib/platforms/connect.ts — implements; the refresh leg used here
 * does not need PKCE, only the original client credentials, matching standard OAuth 2.1
 * confidential-client refresh semantics).
 *
 * No SDK exists for Kick (unlike Twurple for Twitch or googleapis for YouTube), so token refresh
 * is hand-rolled here rather than delegated. Rather than tracking a token's expiry timestamp
 * (never persisted — only the token strings are stored, matching every other platform in this
 * codebase), api.ts's KickApiClient refreshes reactively: it attempts a call with the current
 * access token, and on a 401 refreshes once and retries once. That sidesteps clock-skew and
 * "how long is a Kick token actually valid for" (unverified) entirely — the token is only ever
 * refreshed when it's actually observed to have stopped working.
 */
import { type Database, schema } from '@streamtool/db';
import { createLogger, decryptSecret, encryptSecret } from '@streamtool/shared';
import { and, eq, isNull } from 'drizzle-orm';

const log = createLogger('kick');

const TOKEN_URL = 'https://id.kick.com/oauth/token';

export type AccountRole = 'streamer' | 'bot';

export interface KickAccount {
  id: number;
  role: AccountRole;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  externalUserId: string | null;
  username: string | null;
  /** Set on every (re)connect from the Dashboard: tells one authorisation from the next. */
  connectedAt?: Date | null;
}

async function loadRow(db: Database, role: AccountRole): Promise<KickAccount | null> {
  const [row] = await db
    .select()
    .from(schema.platformAccounts)
    .where(
      and(
        eq(schema.platformAccounts.platform, 'kick'),
        eq(schema.platformAccounts.role, role),
        // Disabled accounts are treated exactly like "not connected" — see schema.ts's doc
        // comment on platformAccounts.enabled for why the row (and its tokens) is kept, not wiped.
        eq(schema.platformAccounts.enabled, true),
      ),
    )
    .limit(1);

  if (!row?.oauthClientId || !row.oauthClientSecret || !row.accessToken || !row.refreshToken) {
    return null;
  }

  return {
    id: row.id,
    role,
    clientId: decryptSecret(row.oauthClientId),
    clientSecret: decryptSecret(row.oauthClientSecret),
    accessToken: decryptSecret(row.accessToken),
    refreshToken: decryptSecret(row.refreshToken),
    externalUserId: row.externalUserId,
    username: row.username,
    connectedAt: row.connectedAt,
  };
}

/** Loads whichever of the streamer/bot platform_accounts rows are fully configured — mirrors
 * youtube's loadGoogleAccounts (each role independently authed, unlike Twitch which authorizes
 * one app twice) since Kick's BYO-app model, per the Dashboard's connect flow, gives each role
 * its own client id/secret. */
export async function loadKickAccounts(db: Database): Promise<KickAccount[]> {
  const accounts: KickAccount[] = [];
  for (const role of ['streamer', 'bot'] as const) {
    const account = await loadRow(db, role);
    if (account) accounts.push(account);
  }
  return accounts;
}

/** Refreshes `account`'s access token against Kick's token endpoint and persists the result
 * (including a rotated refresh token, if Kick issues one — OAuth 2.1 refresh token rotation is
 * common and Kick's docs suggest they follow it) back to platform_accounts. Mutates `account` in
 * place so a caller holding a reference sees the new token immediately, matching how
 * RefreshingAuthProvider/GoogleAccountAuth's 'tokens' event update their own in-memory state. */
export async function refreshAccessToken(db: Database, account: KickAccount): Promise<void> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: account.refreshToken,
      client_id: account.clientId,
      client_secret: account.clientSecret,
    }),
  });
  if (!res.ok) {
    throw new Error(`kick token refresh failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as { access_token: string; refresh_token?: string };
  account.accessToken = body.access_token;
  if (body.refresh_token) account.refreshToken = body.refresh_token;

  await db
    .update(schema.platformAccounts)
    .set({
      accessToken: encryptSecret(account.accessToken),
      refreshToken: encryptSecret(account.refreshToken),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.platformAccounts.id, account.id),
        // Reconnected or disconnected while this ran: the newer tokens stay.
        account.connectedAt
          ? eq(schema.platformAccounts.connectedAt, account.connectedAt)
          : isNull(schema.platformAccounts.connectedAt),
      ),
    )
    .catch((err) => {
      log.error('failed to persist refreshed kick token', { accountId: account.id, error: err });
      throw err;
    });
}
