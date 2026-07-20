import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import * as client from 'openid-client';
import { db } from '@/lib/db';

let configPromise: Promise<client.Configuration> | undefined;

export function keycloakEnabled() {
  return Boolean(process.env.REALM_URL && process.env.CLIENT_ID && process.env.CLIENT_SECRET);
}

function getConfig() {
  if (!keycloakEnabled()) throw new Error('Keycloak OIDC is not configured');
  configPromise ??= client.discovery(
    new URL(process.env.REALM_URL!),
    process.env.CLIENT_ID!,
    process.env.CLIENT_SECRET!,
  );
  return configPromise;
}

export async function buildKeycloakAuthorizeUrl(redirectUri: string, state: string) {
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

export async function completeKeycloakCallback(
  currentUrl: URL,
  codeVerifier: string,
  state: string,
) {
  const config = await getConfig();
  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: codeVerifier,
    expectedState: state,
  });
  const claims = tokens.claims();
  if (!claims?.sub) throw new Error('Keycloak did not return a subject claim');
  return { sub: claims.sub, username: (claims.preferred_username as string) ?? claims.sub };
}

/**
 * Keycloak is a self-hosted IdP the admin controls directly, so (unlike the
 * Twitch/YouTube login flow) any identity that successfully completes OIDC
 * against it is already trusted — there is no separate "connected streamer
 * account" to check it against, and no new-login toggle either (the admin's
 * own Keycloak client/realm configuration is already the access control for
 * this provider). A first-time Keycloak login bootstraps the 'owner' account
 * if none exists yet, otherwise creates an additional 'noaccess' account —
 * same non-linking behavior as the Twitch/YouTube path, see
 * platform-oauth-login.ts's findOrLinkUserByIdentity for the parallel logic.
 */
export async function findOrLinkKeycloakUser(identity: { sub: string; username: string }) {
  const [existing] = await db()
    .select()
    .from(schema.users)
    .where(eq(schema.users.keycloakSub, identity.sub));
  if (existing) return existing;

  const [anyUser] = await db().select({ id: schema.users.id }).from(schema.users).limit(1);
  const role = anyUser ? 'noaccess' : 'owner';

  const [created] = await db()
    .insert(schema.users)
    .values({ username: identity.username, keycloakSub: identity.sub, role })
    .returning();
  return created;
}
