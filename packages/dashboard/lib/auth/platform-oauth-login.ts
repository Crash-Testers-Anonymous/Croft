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
import { getDashboardSettings } from '@/lib/dashboard-settings';
import { db } from '@/lib/db';

export type LoginProvider = 'twitch' | 'youtube';

export interface LoginIdentity {
  id: string;
  username: string;
  /** Twitch: is this person a moderator of that channel? */
  moderates?(channelId: string): Promise<boolean>;
}

interface ProviderSpec {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  fetchIdentity(accessToken: string, clientId: string): Promise<LoginIdentity>;
}

/** Asked with the person's own token (user:read:moderated_channels), so the streamer's isn't needed. */
export async function moderatesChannel(
  accessToken: string,
  clientId: string,
  userId: string,
  channelId: string,
): Promise<boolean> {
  let after: string | undefined;
  do {
    const params = new URLSearchParams({ user_id: userId, first: '100' });
    if (after) params.set('after', after);
    const res = await fetch(`https://api.twitch.tv/helix/moderation/channels?${params}`, {
      headers: { authorization: `Bearer ${accessToken}`, 'client-id': clientId },
    });
    if (!res.ok) throw new Error('Twitch moderator lookup failed — try again.');
    const body = await res.json();
    if (body.data?.some((c: { broadcaster_id: string }) => c.broadcaster_id === channelId)) {
      return true;
    }
    after = body.pagination?.cursor;
  } while (after);
  return false;
}

const SPECS: Record<LoginProvider, ProviderSpec> = {
  twitch: {
    authorizeUrl: 'https://id.twitch.tv/oauth2/authorize',
    tokenUrl: 'https://id.twitch.tv/oauth2/token',
    scope: 'user:read:email user:read:moderated_channels',
    async fetchIdentity(accessToken, clientId) {
      const res = await fetch('https://api.twitch.tv/helix/users', {
        headers: { authorization: `Bearer ${accessToken}`, 'client-id': clientId },
      });
      if (!res.ok) throw new Error('Twitch identity lookup failed');
      const body = await res.json();
      const user = body.data?.[0];
      if (!user) throw new Error('Twitch identity lookup returned no user');
      return {
        id: user.id,
        username: user.login,
        moderates: (channelId) => moderatesChannel(accessToken, clientId, user.id, channelId),
      };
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
 * Verifies `identity` is the streamer account connected to this installation. Only enforced for
 * the bootstrap case (no owner exists yet) — the very first account this install ever creates
 * should be the connected streamer, not an arbitrary Twitch/YouTube login. Once an owner exists,
 * this check no longer applies to subsequent logins: any Twitch/YouTube identity may create a
 * new account (mod for the channel's Twitch mods, else noaccess), gated instead by the
 * allowNew*Logins toggle below — see the design doc for why this replaced the old "every login
 * must be the streamer" hard gate.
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

const TOGGLE_KEY: Record<LoginProvider, string> = {
  twitch: 'allowNewTwitchLogins',
  youtube: 'allowNewYoutubeLogins',
};

async function newLoginsAllowed(provider: LoginProvider): Promise<boolean> {
  const settings = await getDashboardSettings();
  const value = settings[TOGGLE_KEY[provider]];
  // Defaults to allowed — an owner who never visits the Users page to turn this off shouldn't
  // suddenly find Twitch/YouTube sign-in silently broken for a co-streamer/mod they invited.
  return value !== false;
}

export async function findOrLinkUserByIdentity(provider: LoginProvider, identity: LoginIdentity) {
  const column = provider === 'twitch' ? schema.users.twitchUserId : schema.users.youtubeUserId;
  const channelId =
    provider === 'twitch' ? (await getStreamerAccount('twitch'))?.externalUserId : undefined;
  // The broadcaster is the owner, whatever that account signs in with otherwise. Only the owner can
  // change who the broadcaster is (platforms/[platform]/connect/callback).
  if (channelId && identity.id === channelId) {
    const [owner] = await db().select().from(schema.users).where(eq(schema.users.role, 'owner'));
    if (owner) return owner;
  }

  const [existing] = await db().select().from(schema.users).where(eq(column, identity.id));
  if (existing) return existing;

  const [anyUser] = await db().select({ id: schema.users.id }).from(schema.users).limit(1);

  if (!anyUser) {
    // No account exists at all yet: this must be the connected streamer identity — it
    // bootstraps the first, 'owner'-role account.
    await assertIdentityIsStreamer(provider, identity);
    const values =
      provider === 'twitch'
        ? { username: identity.username, twitchUserId: identity.id, role: 'owner' as const }
        : { username: identity.username, youtubeUserId: identity.id, role: 'owner' as const };
    const [created] = await db().insert(schema.users).values(values).returning();
    return created;
  }

  // An owner (or other user) already exists — this is a brand-new, never-seen identity trying
  // to create an ADDITIONAL account, gated by the per-provider toggle rather than the
  // streamer-identity check above (that check only ever applied to the bootstrap case).
  if (!(await newLoginsAllowed(provider))) {
    throw new Error(
      `New account creation via ${provider === 'twitch' ? 'Twitch' : 'YouTube'} sign-in is currently disabled for this installation — ask an owner to enable it on the Users page, or to create you a local account.`,
    );
  }
  // The channel's own mods don't have to wait for approval.
  const isMod = channelId ? await identity.moderates?.(channelId) : false;
  const values =
    provider === 'twitch'
      ? {
          username: identity.username,
          twitchUserId: identity.id,
          role: isMod ? ('mod' as const) : ('noaccess' as const),
        }
      : { username: identity.username, youtubeUserId: identity.id, role: 'noaccess' as const };
  const [created] = await db().insert(schema.users).values(values).returning();
  return created;
}
