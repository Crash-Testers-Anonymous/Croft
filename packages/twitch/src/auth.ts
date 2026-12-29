/**
 * BYO Twitch Developer app auth (Phase 1/3 requirement). The streamer enters
 * their own app's Client ID/Secret via the Dashboard; that — and every
 * access/refresh token — is stored encrypted in platform_accounts and only
 * ever decrypted in-process here. Nothing Twitch-specific is baked into the
 * codebase itself.
 *
 * Token refresh/storage is delegated to @twurple/auth's RefreshingAuthProvider
 * rather than hand-rolled, per PR review — it already handles refresh races,
 * cached-failure backoff, and per-user/per-intent token resolution correctly.
 */
import { type Database, schema } from '@streamtool/db';
import { createLogger, decryptSecret, encryptSecret, TWITCH_SCOPES } from '@streamtool/shared';
import { type AccessToken, RefreshingAuthProvider } from '@twurple/auth';
import { and, eq } from 'drizzle-orm';

const log = createLogger('twitch');

export type AccountRole = 'streamer' | 'bot';

interface AccountRow {
  role: AccountRole;
  /** null on a bot row: the bot is authorized with the streamer's app (see buildAuth). */
  clientId: string | null;
  clientSecret: string | null;
  accessToken: string;
  refreshToken: string;
  externalUserId: string;
  username: string | null;
  grantedScopes: string[] | null;
  connectedAt: Date | null;
}

async function loadRow(db: Database, role: AccountRole): Promise<AccountRow | null> {
  const [row] = await db
    .select()
    .from(schema.platformAccounts)
    .where(
      and(
        eq(schema.platformAccounts.platform, 'twitch'),
        eq(schema.platformAccounts.role, role),
        // Disabled accounts are treated exactly like "not connected" — see schema.ts's doc
        // comment on platformAccounts.enabled for why the row (and its tokens) is kept, not wiped.
        eq(schema.platformAccounts.enabled, true),
      ),
    )
    .limit(1);

  if (!row?.accessToken || !row.refreshToken || !row.externalUserId) return null;

  return {
    role,
    clientId: row.oauthClientId ? decryptSecret(row.oauthClientId) : null,
    clientSecret: row.oauthClientSecret ? decryptSecret(row.oauthClientSecret) : null,
    accessToken: decryptSecret(row.accessToken),
    refreshToken: decryptSecret(row.refreshToken),
    externalUserId: row.externalUserId,
    username: row.username,
    grantedScopes: row.grantedScopes,
    connectedAt: row.connectedAt,
  };
}

/**
 * expiresIn/obtainmentTimestamp are unknown at load time (we only persist the
 * token strings), so both are set to 0 — RefreshingAuthProvider treats that as
 * already-expired and proactively refreshes on first use, which both gets us
 * a real expiry to track going forward and confirms the stored token is live.
 *
 * scope must NOT be left empty: RefreshingAuthProvider.getAccessTokenForIntent
 * checks this array locally (compareScopes in @twurple/auth) before ever
 * calling Twitch, and throws "does not have any of the requested scopes" for
 * an empty array regardless of what the real token actually has. We claim what
 * Twitch last reported as granted (see scopes.ts); before that is known we
 * claim TWITCH_SCOPES, and the first refresh replaces it with the real list.
 */
function toAccessToken(row: AccountRow): AccessToken {
  return {
    accessToken: row.accessToken,
    refreshToken: row.refreshToken,
    scope: row.grantedScopes ?? TWITCH_SCOPES,
    expiresIn: 0,
    obtainmentTimestamp: 0,
  };
}

async function persistRefreshedToken(
  db: Database,
  role: AccountRole,
  token: AccessToken,
  connectedAt: Date | null,
): Promise<void> {
  await db
    .update(schema.platformAccounts)
    .set({
      accessToken: encryptSecret(token.accessToken),
      refreshToken: token.refreshToken ? encryptSecret(token.refreshToken) : undefined,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.platformAccounts.platform, 'twitch'),
        eq(schema.platformAccounts.role, role),
        // A session still running on the old token must not overwrite a fresh reconnect.
        connectedAt ? eq(schema.platformAccounts.connectedAt, connectedAt) : undefined,
      ),
    );
}

export interface TwitchAuth {
  authProvider: RefreshingAuthProvider;
  streamerUserId: string;
  streamerUsername: string | null;
  /** null when no separate bot account is configured — callers should fall back to streamerUserId. */
  botUserId: string | null;
  /** Changes whenever either account is (re)connected, so the connector picks up the new token. */
  sessionKey: string;
}

/**
 * Builds one RefreshingAuthProvider for the whole service. Twurple's `asUser`
 * context-switching (see api.ts) requires every user it acts as to be
 * registered on the SAME auth provider/app — which matches how Twitch bot
 * accounts actually work in practice: one Developer app, authorized twice
 * (once as the streamer, once as the bot). The streamer row's client id/secret
 * is treated as that one app; a bot row's own oauthClientId/Secret columns (if
 * ever populated differently) are intentionally not used for a second app.
 */
export async function buildAuth(db: Database): Promise<TwitchAuth | null> {
  const streamerRow = await loadRow(db, 'streamer');
  if (!streamerRow?.clientId || !streamerRow.clientSecret) return null;

  const authProvider = new RefreshingAuthProvider({
    clientId: streamerRow.clientId,
    clientSecret: streamerRow.clientSecret,
  });
  const botRow = await loadRow(db, 'bot');
  authProvider.onRefresh((userId, token) => {
    const isStreamer = userId === streamerRow.externalUserId;
    void persistRefreshedToken(
      db,
      isStreamer ? 'streamer' : 'bot',
      token,
      isStreamer ? streamerRow.connectedAt : (botRow?.connectedAt ?? null),
    ).catch((err) => log.error('failed to persist refreshed token', { userId, error: err }));
  });

  authProvider.addUser(streamerRow.externalUserId, toAccessToken(streamerRow), ['streamer']);

  let botUserId: string | null = null;
  if (botRow) {
    authProvider.addUser(botRow.externalUserId, toAccessToken(botRow), ['chat', 'bot']);
    botUserId = botRow.externalUserId;
  } else {
    // No separate bot account configured — the streamer's own token doubles as chat/mod intent.
    authProvider.addIntentsToUser(streamerRow.externalUserId, ['chat', 'bot']);
  }

  return {
    authProvider,
    streamerUserId: streamerRow.externalUserId,
    streamerUsername: streamerRow.username,
    botUserId,
    sessionKey: [
      streamerRow.externalUserId,
      streamerRow.connectedAt?.getTime(),
      botUserId,
      botRow?.connectedAt?.getTime(),
    ].join(':'),
  };
}
