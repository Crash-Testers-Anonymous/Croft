import { type Database, viewerWalkons } from '@streamtool/db';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { getBroadcastPair } from './broadcasts.js';

type Walkon = typeof viewerWalkons.$inferSelect;

export async function findWalkon(
  db: Database,
  platform: string,
  userId: string,
): Promise<Walkon | null> {
  const [row] = await db
    .select()
    .from(viewerWalkons)
    .where(and(eq(viewerWalkons.platform, platform), eq(viewerWalkons.userId, userId)));
  return row ?? null;
}

/**
 * Claims a walk-on for the running broadcast so it plays once per stream, across restarts. null
 * when it played already, or offline.
 */
export async function claimWalkon(
  db: Database,
  walkonId: number,
  now = new Date(),
): Promise<Walkon | null> {
  const { current } = await getBroadcastPair(db, now);
  if (!current) return null;
  const [claimed] = await db
    .update(viewerWalkons)
    .set({ lastPlayedAt: now })
    .where(
      and(
        eq(viewerWalkons.id, walkonId),
        or(isNull(viewerWalkons.lastPlayedAt), lt(viewerWalkons.lastPlayedAt, current.start)),
      ),
    )
    .returning();
  return claimed ?? null;
}
