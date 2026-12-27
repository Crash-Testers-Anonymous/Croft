/**
 * Authorizes the streamer's own Twitch app / Google Cloud OAuth client / Kick app against a
 * specific platform_accounts row (role: streamer|bot) — distinct from
 * lib/auth/platform-oauth-login.ts, which reuses the SAME app to log INTO the dashboard. This
 * flow is what actually fills in accessToken/refreshToken/externalUserId so the
 * twitch/youtube/kick connector services can act as that account.
 *
 * Twitch has one app authorized twice (see packages/twitch/src/auth.ts —
 * the bot row's own oauthClientId/Secret are never read). YouTube and Kick accounts are
 * independent: each role's row carries its own client id/secret, so a bot can live in a
 * different Google Cloud project / Kick Developer app than the streamer.
 *
 * Kick's authorization-code leg additionally requires PKCE (docs.kick.com — UNVERIFIED against a
 * live account, see packages/kick/src/auth.ts's own doc comment) — buildConnectAuthorizeUrl
 * returns a codeVerifier for that case, which the caller (connect/start's route handler) must
 * stash somewhere it can hand back to completeConnectCallback on the return leg.
 */

import { createHash, randomBytes } from 'node:crypto';
import { schema } from '@streamtool/db';
import { decryptSecret, TWITCH_SCOPES as TWITCH_SCOPES_LIST } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';

export type ConnectPlatform = 'twitch' | 'youtube' | 'kick';
export type AccountRole = 'streamer' | 'bot';

const TWITCH_SCOPES = TWITCH_SCOPES_LIST.join(' ');

const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'openid',
  'email',
].join(' ');

// UNVERIFIED: exact scope names — modeled on Kick's documented OAuth scope catalog
// (docs.kick.com). Confirm against a live Kick Developer app before relying on this.
const KICK_SCOPES = [
  'user:read',
  'channel:read',
  'channel:write',
  'chat:write',
  'events:subscribe',
].join(' ');

function base64url(input: Buffer): string {
  return input.toString('base64url');
}

function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64url(randomBytes(32));
  const codeChallenge = base64url(createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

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
): Promise<{ url: string; codeVerifier?: string }> {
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
    return { url: `https://id.twitch.tv/oauth2/authorize?${params}` };
  }
  if (platform === 'kick') {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: KICK_SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    // UNVERIFIED: authorize endpoint path — assumed to mirror the token endpoint's
    // id.kick.com host (see packages/kick/src/auth.ts's TOKEN_URL).
    return { url: `https://id.kick.com/oauth/authorize?${params}`, codeVerifier };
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
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
}

export async function completeConnectCallback(
  platform: ConnectPlatform,
  role: AccountRole,
  code: string,
  redirectUri: string,
  codeVerifier?: string,
) {
  const creds = await credentialsForRole(platform, role);
  if (!creds) throw new Error(`No ${platform} OAuth app configured`);

  const tokenUrl =
    platform === 'twitch'
      ? 'https://id.twitch.tv/oauth2/token'
      : platform === 'kick'
        ? 'https://id.kick.com/oauth/token'
        : 'https://oauth2.googleapis.com/token';
  if (platform === 'kick' && !codeVerifier) {
    throw new Error('Missing PKCE verifier — try connecting again.');
  }
  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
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
  } else if (platform === 'kick') {
    // UNVERIFIED: identity-lookup endpoint/response shape — mirrors packages/kick/src/api.ts's
    // getCurrentUser, duplicated here since this lib has no dependency on the kick service package.
    const res = await fetch('https://api.kick.com/public/v1/users', {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    if (!res.ok) throw new Error('Kick identity lookup failed');
    const body = await res.json();
    const user = body.data?.[0];
    if (!user) throw new Error('Kick identity lookup returned no user');
    externalUserId = String(user.user_id);
    username = user.name ?? null;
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
    // Twitch returns the granted scopes as an array; the twitch service re-checks them.
    ...(platform === 'twitch' && Array.isArray(tokens.scope)
      ? { grantedScopes: tokens.scope as string[] }
      : {}),
  };
}
