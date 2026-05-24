/**
 * Authorizes the streamer's own Twitch app / Google Cloud OAuth client
 * against a specific platform_accounts row (role: streamer|bot) — distinct
 * from lib/auth/platform-oauth-login.ts, which reuses the SAME app to log
 * INTO the dashboard. This flow is what actually fills in
 * accessToken/refreshToken/externalUserId so the twitch/youtube connector
 * services can act as that account.
 *
 * Twitch has one app authorized twice (see packages/twitch/src/auth.ts —
 * the bot row's own oauthClientId/Secret are never read). YouTube accounts
 * are independent: each role's row carries its own client id/secret, so a
 * bot can live in a different Google Cloud project than the streamer.
 */

import { schema } from '@streamtool/db';
import { decryptSecret } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';

export type ConnectPlatform = 'twitch' | 'youtube';
export type AccountRole = 'streamer' | 'bot';

const TWITCH_SCOPES = [
  'chat:read',
  'chat:edit',
  'channel:manage:broadcast',
  'channel:manage:predictions',
  'channel:manage:polls',
  'channel:manage:redemptions',
  'channel:read:redemptions',
  'clips:edit',
  'moderator:manage:banned_users',
  'moderator:manage:chat_messages',
  'moderator:manage:shoutouts',
  'user:read:email',
].join(' ');

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'openid',
  'email',
].join(' ');

async function credentialsForRole(platform: ConnectPlatform, role: AccountRole) {
  // Twitch always authorizes against the streamer row's app, even for the bot role.
  const lookupRole: AccountRole = platform === 'twitch' ? 'streamer' : role;
  const [account] = await db()
    .select()
    .from(schema.platformAccounts)
    .where(
      and(
        eq(schema.platformAccounts.platform, platform),
        eq(schema.platformAccounts.role, lookupRole),
      ),
    );
  if (!account?.oauthClientId || !account?.oauthClientSecret) return null;
  return {
    clientId: decryptSecret(account.oauthClientId),
    clientSecret: decryptSecret(account.oauthClientSecret),
  };
}

export async function buildConnectAuthorizeUrl(
  platform: ConnectPlatform,
  role: AccountRole,
  redirectUri: string,
  state: string,
) {
  const creds = await credentialsForRole(platform, role);
  if (!creds) {
    throw new Error(
      `Save a ${platform} OAuth app before authorizing ${role === 'bot' ? 'the bot' : 'yourself'}.`,
    );
  }
  if (platform === 'twitch') {
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: TWITCH_SCOPES,
      state,
      force_verify: 'true',
    });
    return `https://id.twitch.tv/oauth2/authorize?${params}`;
  }
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_SCOPES,
    state,
    access_type: 'offline',
    prompt: 'consent',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export async function completeConnectCallback(
  platform: ConnectPlatform,
  role: AccountRole,
  code: string,
  redirectUri: string,
) {
  const creds = await credentialsForRole(platform, role);
  if (!creds) throw new Error(`No ${platform} OAuth app configured`);

  const tokenUrl =
    platform === 'twitch'
      ? 'https://id.twitch.tv/oauth2/token'
      : 'https://oauth2.googleapis.com/token';
  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });
  if (!tokenRes.ok) throw new Error(`${platform} token exchange failed: ${await tokenRes.text()}`);
  const tokens = await tokenRes.json();

  let externalUserId: string;
  let username: string | null;
  if (platform === 'twitch') {
    const res = await fetch('https://api.twitch.tv/helix/users', {
      headers: { authorization: `Bearer ${tokens.access_token}`, 'client-id': creds.clientId },
    });
    const body = await res.json();
    const user = body.data?.[0];
    if (!user) throw new Error('Twitch identity lookup returned no user');
    externalUserId = user.id;
    username = user.login;
  } else {
    const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    const body = await res.json();
    externalUserId = body.sub;
    username = body.email ?? body.name ?? null;
  }

  return {
    accessToken: tokens.access_token as string,
    refreshToken: (tokens.refresh_token as string | undefined) ?? null,
    externalUserId,
    username,
  };
}
