/** Settings and blocked viewers of the screen games (catching, drop/plinko, avatars). */
import {
  avatarProfiles,
  chatMessages,
  type Database,
  dropThrows,
  pokedexEntries,
  screenBlocks,
  screenGameSettings,
} from '@streamtool/db';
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
  /** The name to show; the username when there is none. */
  displayName?: string;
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

type Source = 'manual' | 'platform';

const keysOf = (v: { userId: string; username: string }) =>
  [v.userId, v.username.toLowerCase()].filter(Boolean);

const rowsOf = (platform: string, v: { userId: string; username: string }) =>
  and(eq(screenBlocks.platform, platform), inArray(screenBlocks.viewer, keysOf(v)));

/** Leaves exactly one row for the viewer. A dashboard hide outranks anything a platform says. */
async function writeBlock(
  db: Database,
  platform: string,
  viewer: { userId: string; username: string; name: string },
  until: Date | null,
  source: Source,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.select().from(screenBlocks).where(rowsOf(platform, viewer));
    if (source === 'platform' && rows.some((r) => r.source === 'manual')) return;
    await tx.delete(screenBlocks).where(rowsOf(platform, viewer));
    const key = viewer.userId || viewer.username.toLowerCase();
    const values = { name: viewer.name, until, source };
    await tx
      .insert(screenBlocks)
      .values({ platform, viewer: key, ...values })
      .onConflictDoUpdate({ target: [screenBlocks.platform, screenBlocks.viewer], set: values });
  });
}

/** A platform ban or timeout; `until` null is a permanent ban. */
export async function blockViewer(
  db: Database,
  platform: string,
  source: { userId: string; username: string; displayName?: string },
  until: Date | null,
): Promise<void> {
  const name = source.displayName || source.username;
  await writeBlock(db, platform, { ...source, name }, until, 'platform');
}

/** An unban lifts what the platform put there, never a dashboard hide. */
export async function liftPlatformBlock(
  db: Database,
  platform: string,
  viewer: { userId: string; username: string },
): Promise<void> {
  await db
    .delete(screenBlocks)
    .where(and(rowsOf(platform, viewer), eq(screenBlocks.source, 'platform')));
}

/** Everyone who has been seen under this name (display name, username or id). */
async function knownViewers(db: Database, platform: string, typed: string) {
  const name = typed.toLowerCase();
  const tables = [chatMessages, avatarProfiles, pokedexEntries, dropThrows];
  const found = new Map<string, { userId: string; username: string; name: string }>();
  for (const table of tables) {
    const rows = await db
      .selectDistinct({
        userId: table.userId,
        username: table.username,
        name: table.displayName,
      })
      .from(table)
      .where(
        and(
          eq(table.platform, platform),
          or(
            sql`lower(ltrim(${table.displayName}, '@')) = ${name}`,
            sql`lower(${table.username}) = ${name}`,
            eq(table.userId, typed),
          ),
        ),
      );
    for (const row of rows) found.set(row.userId, { ...row, name: row.name || row.username });
  }
  return [...found.values()];
}

/**
 * Hide by name from the dashboard. `matched` is how many known viewers go by it. Someone not seen
 * yet can still be hidden by login name, except on YouTube, where the login is a channel id.
 */
export async function hideViewer(
  db: Database,
  platform: string,
  typed: string,
): Promise<{ matched: number; hidden: boolean }> {
  const name = typed.trim().replace(/^@/, '');
  if (!name) return { matched: 0, hidden: false };
  const known = await knownViewers(db, platform, name);
  for (const viewer of known) await writeBlock(db, platform, viewer, null, 'manual');
  if (known.length > 0) return { matched: known.length, hidden: true };
  if (platform === 'youtube') return { matched: 0, hidden: false };
  await writeBlock(db, platform, { userId: '', username: name, name }, null, 'manual');
  return { matched: 0, hidden: true };
}

export async function listBlocks(db: Database) {
  return db.select().from(screenBlocks).orderBy(desc(screenBlocks.createdAt)).limit(200);
}

export async function removeBlock(db: Database, id: number): Promise<boolean> {
  const rows = await db.delete(screenBlocks).where(eq(screenBlocks.id, id)).returning();
  return rows.length > 0;
}
