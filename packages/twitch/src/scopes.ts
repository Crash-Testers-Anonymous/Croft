/**
 * Reads the scopes Twitch really granted each connected token (token validate endpoint) and
 * stores them on platform_accounts, so features can ask before using one.
 */
import { type Database, schema } from '@streamtool/db';
import { createLogger, type TwitchScopeRole, twitchScopeRole } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import type { TwitchAuth } from './auth.js';

const log = createLogger('twitch');

export async function fetchGrantedScopes(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const res = await fetchImpl('https://id.twitch.tv/oauth2/validate', {
    headers: { authorization: `OAuth ${accessToken}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`token validate failed with ${res.status}`);
  const body = (await res.json()) as { scopes?: string[] | null };
  return body.scopes ?? [];
}

/**
 * Never throws: chat and EventSub must connect even if the scopes cannot be read. When they are
 * unknown the returned check says yes, and Twitch itself refuses what the token cannot do.
 */
export async function syncGrantedScopes(
  db: Database,
  auth: TwitchAuth,
  fetchImpl: typeof fetch = fetch,
): Promise<(scope: string) => boolean> {
  const users: [TwitchScopeRole, string][] = [['streamer', auth.streamerUserId]];
  if (auth.botUserId) users.push(['bot', auth.botUserId]);

  const granted = new Map<TwitchScopeRole, string[]>();
  for (const [role, userId] of users) {
    try {
      const token = await auth.authProvider.getAccessTokenForUser(userId);
      if (!token) continue;
      const scopes = await fetchGrantedScopes(token.accessToken, fetchImpl);
      granted.set(role, scopes);
      await db
        .update(schema.platformAccounts)
        .set({ grantedScopes: scopes })
        .where(
          and(
            eq(schema.platformAccounts.platform, 'twitch'),
            eq(schema.platformAccounts.role, role),
          ),
        );
    } catch (error) {
      log.warn('could not read granted scopes', { role, error });
    }
  }

  return (scope) =>
    granted.get(twitchScopeRole(scope, Boolean(auth.botUserId)))?.includes(scope) ?? true;
}
