/**
 * What the catch, drop and avatars overlays read when they (re)connect. Core owns the rules and
 * pushes changes; these are read-only snapshots out of Postgres.
 */
import { catchSpawns, type Database, screenGameSettings } from '@streamtool/db';
import { normalizeCatchSettings, type ScreenGame } from '@streamtool/shared';
import { and, eq, gt } from 'drizzle-orm';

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
