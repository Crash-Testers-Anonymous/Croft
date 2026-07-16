import type { Database } from '@streamtool/db';
import { schema } from '@streamtool/db';
import { decryptSecret } from '@streamtool/shared/crypto';
import { and, eq } from 'drizzle-orm';

export interface TikTokAccountConfig {
  username: string;
  sessionId?: string;
}

/**
 * TikTok has no OAuth — the only required config is the streamer's @username.
 * The optional sessionid cookie (for restricted accounts) reuses
 * platform_accounts.access_token, encrypted with the shared crypto util,
 * since that column already exists for exactly this "opaque encrypted
 * credential blob" purpose and no other tiktok-specific secret is needed.
 */
export async function loadTikTokAccount(db: Database): Promise<TikTokAccountConfig | null> {
  const [row] = await db
    .select()
    .from(schema.platformAccounts)
    .where(
      and(
        eq(schema.platformAccounts.platform, 'tiktok'),
        eq(schema.platformAccounts.role, 'streamer'),
        // Disabled accounts are skipped entirely — treated like "not connected" without wiping
        // stored config, see schema.ts's doc comment on platformAccounts.enabled.
        eq(schema.platformAccounts.enabled, true),
      ),
    )
    .limit(1);

  if (!row?.username) return null;

  return {
    username: row.username,
    sessionId: row.accessToken ? decryptSecret(row.accessToken) : undefined,
  };
}
