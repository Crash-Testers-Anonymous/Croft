import { type Database, viewerWalkons } from '@streamtool/db';
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import { getBroadcastPair } from './broadcasts.js';

/**
 * The walk-on to play for this chatter, claimed for the running broadcast so it plays once per
 * stream, across platforms and restarts. null when there is none, it played already, or offline.
 */
export async function claimWalkon(
  db: Database,
  platform: string,
  username: string,
  now = new Date(),
): Promise<typeof viewerWalkons.$inferSelect | null> {
  const rows = await db
    .select()
    .from(viewerWalkons)
    .where(
      and(
        eq(viewerWalkons.username, username.toLowerCase()),
        inArray(viewerWalkons.platform, [platform, 'any']),
      ),
    );
  // A walk-on for this platform wins over an 'any' one.
  const row = rows.find((r) => r.platform === platform) ?? rows[0];
  if (!row) return null;
  const { current } = await getBroadcastPair(db, now);
  if (!current) return null;
  const [claimed] = await db
    .update(viewerWalkons)
    .set({ lastPlayedAt: now })
    .where(
      and(
        eq(viewerWalkons.id, row.id),
        or(isNull(viewerWalkons.lastPlayedAt), lt(viewerWalkons.lastPlayedAt, current.start)),
      ),
    )
    .returning();
  return claimed ?? null;
}
