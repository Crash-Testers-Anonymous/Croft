import type { Database } from '@streamtool/db';
import { platformAccounts, youtubeTimedBans } from '@streamtool/db';
import { and, eq, isNull } from 'drizzle-orm';

export type PlatformAccountRow = typeof platformAccounts.$inferSelect;
export type TimedBanRow = typeof youtubeTimedBans.$inferSelect;

export function loadYoutubeAccounts(db: Database): Promise<PlatformAccountRow[]> {
  // Disabled accounts are skipped entirely — treated like "not connected" without wiping their
  // stored tokens/config, see schema.ts's doc comment on platformAccounts.enabled.
  return db
    .select()
    .from(platformAccounts)
    .where(and(eq(platformAccounts.platform, 'youtube'), eq(platformAccounts.enabled, true)));
}

export async function updateAccountTokens(
  db: Database,
  id: number,
  tokens: { accessToken: string; refreshToken?: string },
): Promise<void> {
  await db
    .update(platformAccounts)
    .set({
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
      updatedAt: new Date(),
    })
    .where(eq(platformAccounts.id, id));
}

export function loadPendingTimedBans(db: Database): Promise<TimedBanRow[]> {
  return db.select().from(youtubeTimedBans).where(isNull(youtubeTimedBans.liftedAt));
}

export async function insertTimedBan(
  db: Database,
  row: {
    liveChatId: string;
    banId: string;
    bannedUserId: string;
    bannedUsername: string;
    expiresAt: Date;
  },
): Promise<TimedBanRow> {
  const [inserted] = await db.insert(youtubeTimedBans).values(row).returning();
  return inserted;
}

export function findPendingTimedBanByBanId(db: Database, banId: string): Promise<TimedBanRow[]> {
  return db
    .select()
    .from(youtubeTimedBans)
    .where(and(eq(youtubeTimedBans.banId, banId), isNull(youtubeTimedBans.liftedAt)))
    .limit(1);
}

export async function markTimedBanLifted(db: Database, id: number): Promise<void> {
  await db
    .update(youtubeTimedBans)
    .set({ liftedAt: new Date() })
    .where(eq(youtubeTimedBans.id, id));
}
