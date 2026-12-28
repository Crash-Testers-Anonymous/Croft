/**
 * Throws and spawns are only needed for cooldowns, today's best and the last spawn, so old ones go.
 * The Pokedex is what viewers keep, and is never touched. The viewer features' old rows go along.
 */
import { catchSpawns, type Database, dropThrows, pruneViewerFeatures } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { and, lt, ne, sql } from 'drizzle-orm';
import { LURK_MAX_MS } from '../viewer/lurk.js';

const log = createLogger('core').child({ module: 'screen-cleanup' });
const KEEP_MS = 7 * 86_400_000;

export async function cleanupScreenRows(db: Database, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - KEEP_MS);
  await db.delete(dropThrows).where(lt(dropThrows.createdAt, before));
  await db.delete(catchSpawns).where(
    and(
      lt(catchSpawns.spawnedAt, before),
      ne(catchSpawns.status, 'open'),
      // The newest one times the next appearance.
      sql`${catchSpawns.id} <> (SELECT max(id) FROM ${catchSpawns})`,
    ),
  );
}

export function startScreenCleanup(db: Database, everyMs = 3_600_000): NodeJS.Timeout {
  const run = async () => {
    await cleanupScreenRows(db).catch((err) =>
      log.error('screen game cleanup failed', { error: err }),
    );
    await pruneViewerFeatures(db, LURK_MAX_MS).catch((err) =>
      log.error('viewer feature cleanup failed', { error: err }),
    );
  };
  void run();
  return setInterval(run, everyMs);
}
