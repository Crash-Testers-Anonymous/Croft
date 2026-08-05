import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import * as client from 'openid-client';
import { db } from '@/lib/db';

let configPromise: Promise<client.Configuration> | undefined;

export function oidcEnabled() {
  return Boolean(process.env.REALM_URL && process.env.CLIENT_ID && process.env.CLIENT_SECRET);
}

function getConfig() {
  if (!oidcEnabled()) throw new Error('OIDC is not configured');
  configPromise ??= client.discovery(
    new URL(process.env.REALM_URL!),
    process.env.CLIENT_ID!,
    process.env.CLIENT_SECRET!,
  );
  return configPromise;
}

export async function buildOidcAuthorizeUrl(redirectUri: string, state: string) {
  const config = await getConfig();
  const codeVerifier = client.randomPKCECodeVerifier();
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    scope: 'openid profile email',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return { url: url.href, codeVerifier };
}

export async function completeOidcCallback(currentUrl: URL, codeVerifier: string, state: string) {
  const config = await getConfig();
  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: codeVerifier,
    expectedState: state,
  });
  const claims = tokens.claims();
  if (!claims?.sub) throw new Error('OIDC provider did not return a subject claim');
  return { sub: claims.sub, username: (claims.preferred_username as string) ?? claims.sub };
}

/**
 * This module is a generic OIDC (OpenID Connect) login integration built on the standard
 * `openid-client` discovery/authorization-code-with-PKCE flow — it works with any
 * standards-compliant OIDC provider (Keycloak, Authentik, Auth0, Okta, Zitadel, etc.), not just
 * Keycloak specifically. (Formerly named/labeled "Keycloak" throughout this codebase, since that
 * was the first IdP it was tested against — renamed to generic OIDC naming since the
 * implementation never had any Keycloak-specific dependency.)
 *
 * The configured IdP is a self-hosted/admin-controlled provider, so (unlike the Twitch/YouTube
 * login flow) any identity that successfully completes OIDC against it is already trusted — there
 * is no separate "connected streamer account" to check it against, and no new-login toggle either
 * (the admin's own IdP client/realm configuration is already the access control for this
 * provider). A first-time OIDC login bootstraps the 'owner' account if none exists yet, otherwise
 * creates an additional 'noaccess' account — same non-linking behavior as the Twitch/YouTube path,
 * see platform-oauth-login.ts's findOrLinkUserByIdentity for the parallel logic.
 */
export async function findOrLinkOidcUser(identity: { sub: string; username: string }) {
  const [existing] = await db()
    .select()
    .from(schema.users)
    .where(eq(schema.users.oidcSub, identity.sub));
  if (existing) return existing;

  const [anyUser] = await db().select({ id: schema.users.id }).from(schema.users).limit(1);
  const role = anyUser ? 'noaccess' : 'owner';

  const [created] = await db()
    .insert(schema.users)
    .values({ username: identity.username, oidcSub: identity.sub, role })
    .returning();
  return created;
}
