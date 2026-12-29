/**
 * OAuth 2.0 against the streamer's OWN Google Cloud project — never a client
 * id/secret shared across installs. See platform_accounts.oauth_client_id/
 * oauth_client_secret (Phase 1 schema) and packages/youtube's setup-docs.ts
 * for why this is the whole reason this project exists instead of
 * Streamer.bot.
 *
 * Uses `@googleapis/youtube`'s own `auth.OAuth2` (an OAuth2Client instance)
 * rather than a hand-rolled refresh flow — it transparently caches the
 * access token, refreshes it on demand (including for every call the
 * googleapis client makes through it), and emits a 'tokens' event whenever
 * it does so, which is what persists the refreshed (and, if rotated, new
 * refresh) token back to the DB.
 *
 * Deliberately NOT importing `OAuth2Client` from the separate
 * `google-auth-library` package: `@googleapis/youtube` bundles its own copy
 * via `googleapis-common`, and npm can resolve that to a different version
 * than a top-level `google-auth-library` dependency, producing two
 * structurally-incompatible classes of the same name (TS treats classes
 * with private fields as nominal, so this fails to typecheck even though
 * the two versions are otherwise compatible). Deriving the type from
 * `auth.OAuth2` itself sidesteps the whole problem — same reason we don't
 * add `google-auth-library` as a direct dependency here.
 */

import { auth, youtube, type youtube_v3 } from '@googleapis/youtube';
import type { Database } from '@streamtool/db';
import { createLogger, decryptSecret, encryptSecret } from '@streamtool/shared';
import * as repo from './repo.js';

const log = createLogger('youtube');

type OAuth2Client = InstanceType<typeof auth.OAuth2>;

export interface YoutubeAccountConfig {
  id: number;
  role: 'streamer' | 'bot';
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  externalUserId: string | null;
  username: string | null;
  /** When it was signed in last: a new sign-in brings a new token. */
  connectedAt: Date | null;
}

export class GoogleAccountAuth {
  readonly oauth2: OAuth2Client;
  readonly youtube: youtube_v3.Youtube;

  constructor(
    private readonly db: Database,
    private readonly account: YoutubeAccountConfig,
  ) {
    this.oauth2 = new auth.OAuth2(account.clientId, account.clientSecret);
    this.oauth2.setCredentials({ refresh_token: account.refreshToken });
    this.oauth2.on('tokens', (tokens) => {
      if (!tokens.access_token) return;
      repo
        .updateAccountTokens(this.db, this.account.id, {
          accessToken: encryptSecret(tokens.access_token),
          refreshToken: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : undefined,
        })
        .catch((err) => {
          log.error('failed to persist refreshed tokens', { account: this.label, error: err });
        });
    });
    this.youtube = youtube({ version: 'v3', auth: this.oauth2 });
  }

  get id(): number {
    return this.account.id;
  }

  get role(): 'streamer' | 'bot' {
    return this.account.role;
  }

  get externalUserId(): string | null {
    return this.account.externalUserId;
  }

  get connectedAt(): number | undefined {
    return this.account.connectedAt?.getTime();
  }

  get label(): string {
    return this.account.username ?? `youtube:${this.account.role}`;
  }
}

/** Loads every configured youtube platform_accounts row, decrypting its BYO OAuth credentials. */
export async function loadGoogleAccounts(db: Database): Promise<GoogleAccountAuth[]> {
  const rows = await repo.loadYoutubeAccounts(db);
  const accounts: GoogleAccountAuth[] = [];
  for (const row of rows) {
    if (!row.oauthClientId || !row.oauthClientSecret || !row.refreshToken) {
      log.warn(
        `skipping platform_accounts#${row.id} (role=${row.role}) — missing BYO OAuth ` +
          'client id/secret or refresh token. Connect this account from the Dashboard.',
        { accountId: row.id, role: row.role },
      );
      continue;
    }
    accounts.push(
      new GoogleAccountAuth(db, {
        id: row.id,
        role: row.role === 'bot' ? 'bot' : 'streamer',
        clientId: decryptSecret(row.oauthClientId),
        clientSecret: decryptSecret(row.oauthClientSecret),
        refreshToken: decryptSecret(row.refreshToken),
        externalUserId: row.externalUserId,
        username: row.username,
        connectedAt: row.connectedAt,
      }),
    );
  }
  return accounts;
}
