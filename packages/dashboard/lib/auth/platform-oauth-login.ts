/**
 * "Log into the dashboard with Twitch/YouTube" reuses the SAME BYO OAuth app
 * the streamer already registered on the Platforms page (platform_accounts,
 * role='streamer') — no second app to register just to sign in. This means
 * login via a given provider is unavailable until that provider's platform
 * account is configured, which is surfaced on the login page rather than
 * hidden as a mysterious failure.
 */

import { schema } from '@streamtool/db';
import { decryptSecret } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';

export type LoginProvider = 'twitch' | 'youtube';

interface ProviderSpec {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  fetchIdentity(accessToken: string, clientId: string): Promise<{ id: string; username: string }>;
}

const SPECS: Record<LoginProvider, ProviderSpec> = {
  twitch: {
    authorizeUrl: 'https://id.twitch.tv/oauth2/authorize',
    tokenUrl: 'https://id.twitch.tv/oauth2/token',
    scope: 'user:read:email',
    async fetchIdentity(accessToken, clientId) {
      const res = await fetch('https://api.twitch.tv/helix/users', {
        headers: { authorization: `Bearer ${accessToken}`, 'client-id': clientId },
      });
      if (!res.ok) throw new Error('Twitch identity lookup failed');
      const body = await res.json();
      const user = body.data?.[0];
      if (!user) throw new Error('Twitch identity lookup returned no user');
      return { id: user.id, username: user.login };
    },
  },
  youtube: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    async fetchIdentity(accessToken) {
      const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new Error('Google identity lookup failed');
      const body = await res.json();
      return { id: body.sub, username: body.email ?? body.name ?? body.sub };
    },
  },
};

async function getStreamerAccount(provider: LoginProvider) {
  const [account] = await db()
    .select()
    .from(schema.platformAccounts)
    .where(
      and(
        eq(schema.platformAccounts.platform, provider),
        eq(schema.platformAccounts.role, 'streamer'),
      ),
    );
  return account ?? null;
}

async function getStreamerCredentials(provider: LoginProvider) {
  const account = await getStreamerAccount(provider);
  if (!account?.oauthClientId || !account?.oauthClientSecret) return null;
  return {
    clientId: decryptSecret(account.oauthClientId),
    clientSecret: decryptSecret(account.oauthClientSecret),
  };
}

export async function loginProviderAvailable(provider: LoginProvider) {
  return (await getStreamerCredentials(provider)) !== null;
}

export async function buildLoginAuthorizeUrl(
  provider: LoginProvider,
  redirectUri: string,
  state: string,
) {
  const creds = await getStreamerCredentials(provider);
  if (!creds) {
    throw new Error(
      `No ${provider} OAuth app is configured yet — connect it on the Platforms page first.`,
    );
  }
  const spec = SPECS[provider];
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: spec.scope,
    state,
  });
  return `${spec.authorizeUrl}?${params}`;
}

export async function completeLoginCallback(
  provider: LoginProvider,
  code: string,
  redirectUri: string,
) {
  const creds = await getStreamerCredentials(provider);
  if (!creds) throw new Error(`No ${provider} OAuth app is configured`);
  const spec = SPECS[provider];

  const tokenRes = await fetch(spec.tokenUrl, {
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
  if (!tokenRes.ok) {
    throw new Error(`${provider} token exchange failed: ${await tokenRes.text()}`);
  }
  const tokens = await tokenRes.json();
  const identity = await spec.fetchIdentity(tokens.access_token, creds.clientId);
  return identity;
}

/**
 * Verifies `identity` is the streamer account connected to this installation
 * before it is ever allowed to sign in. Without this check, ANY Twitch or
 * YouTube account that completes OAuth would be treated as a legitimate
 * dashboard login — the platform login flow only proves "this person owns
 * some Twitch/YouTube account," not "this person is the streamer running
 * this install." Only the identity whose id matches platform_accounts'
 * `external_user_id` (role='streamer') — i.e. the identity that was used to
 * actually connect that platform account on the Platforms page — is
 * authorized. There is no invite/second-identity flow yet, so this is a
 * hard allow/deny, not a role check.
 */
async function assertIdentityIsStreamer(
  provider: LoginProvider,
  identity: { id: string; username: string },
) {
  const account = await getStreamerAccount(provider);
  if (!account?.externalUserId || identity.id !== account.externalUserId) {
    throw new Error('This identity is not authorized for this installation.');
  }
}

export async function findOrLinkUserByIdentity(
  provider: LoginProvider,
  identity: { id: string; username: string },
) {
  const column = provider === 'twitch' ? schema.users.twitchUserId : schema.users.youtubeUserId;
  const [existing] = await db().select().from(schema.users).where(eq(column, identity.id));
  if (existing) return existing;

  // No user is linked to this identity yet — before provisioning or linking
  // anything, confirm the identity is actually the connected streamer
  // account, not an arbitrary external Twitch/YouTube user.
  await assertIdentityIsStreamer(provider, identity);

  // Single-owner invariant: this installation has at most one dashboard
  // owner. If one already exists (however it was created — local bootstrap,
  // another SSO provider, ...), the verified streamer identity links onto
  // that existing account rather than silently minting a second owner row.
  const [owner] = await db().select().from(schema.users).limit(1);
  if (owner) {
    const [linked] = await db()
      .update(schema.users)
      .set(provider === 'twitch' ? { twitchUserId: identity.id } : { youtubeUserId: identity.id })
      .where(eq(schema.users.id, owner.id))
      .returning();
    return linked;
  }

  // No account exists at all yet: this verified streamer identity bootstraps
  // the first (and, going forward, only) owner account.
  const values =
    provider === 'twitch'
      ? { username: identity.username, twitchUserId: identity.id }
      : { username: identity.username, youtubeUserId: identity.id };
  const [created] = await db().insert(schema.users).values(values).returning();
  return created;
}
