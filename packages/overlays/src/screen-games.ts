/**
 * What the catch, drop and avatars overlays read when they (re)connect. Core owns the rules and
 * pushes changes; these are read-only snapshots out of Postgres.
 */
import {
  avatarProfiles,
  catchSpawns,
  type Database,
  dropThrows,
  screenBlocks,
  screenGameSettings,
} from '@streamtool/db';
import {
  normalizeAvatarSettings,
  normalizeCatchSettings,
  normalizeDropSettings,
  type ScreenGame,
} from '@streamtool/shared';
import { and, desc, eq, gt, sql } from 'drizzle-orm';

export async function rawScreenSettings(db: Database, game: ScreenGame): Promise<unknown> {
  const [row] = await db.select().from(screenGameSettings).where(eq(screenGameSettings.game, game));
  return row?.settings;
}

export async function getCatchSnapshot(db: Database, now = new Date()) {
  const settings = normalizeCatchSettings(await rawScreenSettings(db, 'catch'));
  if (!settings.enabled) return { spawn: null };
  const [row] = await db
    .select()
    .from(catchSpawns)
    .where(and(eq(catchSpawns.status, 'open'), gt(catchSpawns.expiresAt, now)));
  return {
    spawn: row
      ? {
          spawnId: row.id,
          pokemon: { id: row.pokemonId, name: row.name },
          expiresAt: row.expiresAt.toISOString(),
        }
      : null,
  };
}

export async function getDropSnapshot(db: Database, now = new Date()) {
  const settings = normalizeDropSettings(await rawScreenSettings(db, 'drop'));
  if (!settings.enabled) return { enabled: false, best: null };
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: settings.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const [best] = await db
    .select({ user: dropThrows.username, score: dropThrows.score })
    .from(dropThrows)
    .where(eq(dropThrows.day, day))
    .orderBy(desc(dropThrows.score), dropThrows.id)
    .limit(1);
  return { enabled: true, best: best ?? null };
}

export async function getAvatarSnapshot(db: Database, now = new Date()) {
  const settings = normalizeAvatarSettings(await rawScreenSettings(db, 'avatars'));
  if (!settings.enabled) return { enabled: false, max: 0, idleMinutes: 0, avatars: [] };
  const rows = await db
    .select()
    .from(avatarProfiles)
    .where(
      and(
        gt(avatarProfiles.lastSeenAt, new Date(now.getTime() - settings.idleMinutes * 60_000)),
        sql`NOT EXISTS (
          SELECT 1 FROM ${screenBlocks}
          WHERE ${screenBlocks.platform} = ${avatarProfiles.platform}
            AND ${screenBlocks.viewer} IN (${avatarProfiles.userId}, lower(${avatarProfiles.username}))
            AND (${screenBlocks.until} IS NULL OR ${screenBlocks.until} > ${now.toISOString()})
        )`,
      ),
    )
    .orderBy(desc(avatarProfiles.lastSeenAt))
    .limit(settings.maxOnScreen);
  return {
    enabled: true,
    max: settings.maxOnScreen,
    idleMinutes: settings.idleMinutes,
    avatars: rows.map((p) => ({
      id: `${p.platform}:${p.userId}`,
      name: [...p.displayName].slice(0, 25).join(''),
      outfit: p.outfit,
    })),
  };
}
