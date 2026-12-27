/**
 * What the catch, drop and avatars overlays read when they (re)connect. Core owns the rules and
 * pushes changes; these are read-only snapshots out of Postgres.
 */
import { catchSpawns, type Database, dropThrows, screenGameSettings } from '@streamtool/db';
import { normalizeCatchSettings, normalizeDropSettings, type ScreenGame } from '@streamtool/shared';
import { and, desc, eq, gt } from 'drizzle-orm';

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
