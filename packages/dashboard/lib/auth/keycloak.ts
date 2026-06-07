import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import * as client from 'openid-client';
import { db } from '@/lib/db';

let configPromise: Promise<client.Configuration> | undefined;

export function keycloakEnabled() {
  return Boolean(
    process.env.KEYCLOAK_REALM_URL &&
      process.env.KEYCLOAK_CLIENT_ID &&
      process.env.KEYCLOAK_CLIENT_SECRET,
  );
}

function getConfig() {
  if (!keycloakEnabled()) throw new Error('Keycloak OIDC is not configured');
  configPromise ??= client.discovery(
    new URL(process.env.KEYCLOAK_REALM_URL!),
    process.env.KEYCLOAK_CLIENT_ID!,
    process.env.KEYCLOAK_CLIENT_SECRET!,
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
 * account" to check it against. What still needs enforcing is the
 * single-owner invariant: this installation has at most one dashboard
 * owner, so a first-time Keycloak login links onto the existing owner
 * account (however it was created) instead of silently minting a second one.
 */
export async function findOrLinkKeycloakUser(identity: { sub: string; username: string }) {
  const [existing] = await db()
    .select()
    .from(schema.users)
    .where(eq(schema.users.keycloakSub, identity.sub));
  if (existing) return existing;

  const [owner] = await db().select().from(schema.users).limit(1);
  if (owner) {
    const [linked] = await db()
      .update(schema.users)
      .set({ keycloakSub: identity.sub })
      .where(eq(schema.users.id, owner.id))
      .returning();
    return linked;
  }

  const [created] = await db()
    .insert(schema.users)
    .values({ username: identity.username, keycloakSub: identity.sub })
    .returning();
  return created;
}
