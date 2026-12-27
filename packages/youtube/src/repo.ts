import type { Database } from '@streamtool/db';
import { platformAccounts, schema, youtubeTimedBans } from '@streamtool/db';
import { and, eq, isNull, sql } from 'drizzle-orm';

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

const DASHBOARD_SETTINGS_ROW = 'dashboard-settings';

export async function getDashboardSettingsRow(db: Database): Promise<Record<string, unknown>> {
  const [row] = await db
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, DASHBOARD_SETTINGS_ROW));
  return row?.config ?? {};
}

export async function updateActiveBroadcastsInSettings(
  db: Database,
  activeBroadcasts: Array<{ id: string; liveChatId: string; title?: string }>,
): Promise<void> {
  const [row] = await db
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, DASHBOARD_SETTINGS_ROW));
  const currentConfig = row?.config ?? {};
  const patch = { ...currentConfig, youtubeActiveBroadcasts: activeBroadcasts };
  if (row) {
    await db
      .update(schema.integrations)
      .set({ config: patch, updatedAt: new Date() })
      .where(eq(schema.integrations.id, row.id));
  } else {
    await db
      .insert(schema.integrations)
      .values({ name: DASHBOARD_SETTINGS_ROW, enabled: true, config: patch });
  }
}

/** Sets some dashboard settings and leaves the rest of the row as it is, in one statement. */
async function patchDashboardSettings(db: Database, patch: Record<string, unknown>): Promise<void> {
  await db
    .insert(schema.integrations)
    .values({ name: DASHBOARD_SETTINGS_ROW, enabled: true, config: patch })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: {
        config: sql`coalesce(${schema.integrations.config}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      },
    });
}

/** Remembers which broadcast is the vertical (Shorts) one. */
export async function setShortsBroadcastId(db: Database, id: string): Promise<void> {
  await patchDashboardSettings(db, { youtubeShortsBroadcastId: id });
}

/** Remembers the broadcasts Croft created (the newest 20). */
export async function addCroftBroadcasts(
  db: Database,
  added: { id: string; vertical: boolean }[],
): Promise<void> {
  if (added.length === 0) return;
  const before = (await getDashboardSettingsRow(db)).youtubeCroftBroadcasts;
  const all = [...(Array.isArray(before) ? before : []), ...added].slice(-20);
  await patchDashboardSettings(db, { youtubeCroftBroadcasts: all });
}
