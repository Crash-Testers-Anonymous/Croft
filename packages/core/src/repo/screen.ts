/** Settings and blocked viewers of the screen games (catching, drop/plinko, avatars). */
import { type Database, screenBlocks, screenGameSettings } from '@streamtool/db';
import {
  type AvatarSettings,
  type CatchSettings,
  type DropSettings,
  normalizeAvatarSettings,
  normalizeCatchSettings,
  normalizeDropSettings,
  type ScreenGame,
} from '@streamtool/shared';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

export interface Viewer {
  platform: string;
  userId: string;
  username: string;
}

interface SettingsByGame {
  catch: CatchSettings;
  drop: DropSettings;
  avatars: AvatarSettings;
}

const NORMALIZE: { [G in ScreenGame]: (raw: unknown) => SettingsByGame[G] } = {
  catch: normalizeCatchSettings,
  drop: normalizeDropSettings,
  avatars: normalizeAvatarSettings,
};

export async function getScreenSettings<G extends ScreenGame>(
  db: Database,
  game: G,
): Promise<SettingsByGame[G]> {
  const [row] = await db.select().from(screenGameSettings).where(eq(screenGameSettings.game, game));
  return NORMALIZE[game](row?.settings);
}

export async function setScreenSettings<G extends ScreenGame>(
  db: Database,
  game: G,
  raw: unknown,
): Promise<SettingsByGame[G]> {
  const settings = NORMALIZE[game](raw);
  const values = { settings: settings as unknown as Record<string, unknown> };
  await db
    .insert(screenGameSettings)
    .values({ game, ...values })
    .onConflictDoUpdate({ target: screenGameSettings.game, set: values });
  return settings;
}

export async function isViewerBlocked(
  db: Database,
  viewer: Viewer,
  now = new Date(),
): Promise<boolean> {
  const rows = await db
    .select({ id: screenBlocks.id })
    .from(screenBlocks)
    .where(
      and(
        eq(screenBlocks.platform, viewer.platform),
        inArray(screenBlocks.viewer, [viewer.userId, viewer.username.toLowerCase()]),
        or(isNull(screenBlocks.until), sql`${screenBlocks.until} > ${now.toISOString()}`),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** `viewer` is a userId or a username; `until` null blocks until removed. */
export async function blockViewer(
  db: Database,
  platform: string,
  viewer: string,
  until: Date | null,
) {
  // Usernames are compared case-insensitively; userIds (YouTube channel ids) are not.
  const keys = [...new Set([viewer, viewer.toLowerCase()])];
  for (const key of keys) {
    await db
      .insert(screenBlocks)
      .values({ platform, viewer: key, until })
      .onConflictDoUpdate({
        target: [screenBlocks.platform, screenBlocks.viewer],
        set: { until },
      });
  }
}

export async function listBlocks(db: Database) {
  return db.select().from(screenBlocks).orderBy(desc(screenBlocks.createdAt)).limit(200);
}

export async function removeBlock(db: Database, id: number): Promise<boolean> {
  const rows = await db.delete(screenBlocks).where(eq(screenBlocks.id, id)).returning();
  return rows.length > 0;
}
