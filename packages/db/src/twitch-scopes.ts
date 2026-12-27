import { twitchScopeRole } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import type { Database } from './client.js';
import { platformAccounts } from './schema.js';

/**
 * Whether the connected Twitch account that would make this call was really granted `scope`.
 * False when not connected or not read yet, so a feature stays off rather than failing.
 */
export async function hasTwitchScope(db: Database, scope: string): Promise<boolean> {
  const rows = await db
    .select({
      role: platformAccounts.role,
      scopes: platformAccounts.grantedScopes,
      connectedAt: platformAccounts.connectedAt,
    })
    .from(platformAccounts)
    .where(and(eq(platformAccounts.platform, 'twitch'), eq(platformAccounts.enabled, true)));
  const hasBot = rows.some((r) => r.role === 'bot' && r.connectedAt);
  const role = twitchScopeRole(scope, hasBot);
  return rows.find((r) => r.role === role)?.scopes?.includes(scope) ?? false;
}
