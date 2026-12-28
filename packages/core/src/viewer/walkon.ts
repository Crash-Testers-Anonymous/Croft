import { type Database, viewerWalkons } from '@streamtool/db';
import { Cached } from '@streamtool/shared';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { getBroadcastPair } from './broadcasts.js';

type Walkon = typeof viewerWalkons.$inferSelect;

/** Who has a walk-on, so that a chat line of anybody else costs no query. The dashboard writes them. */
const owners = new Cached<Set<string>>();

export async function hasWalkon(db: Database, platform: string, userId: string): Promise<boolean> {
  const ids = await owners.get(async () => {
    const rows = await db
      .select({ platform: viewerWalkons.platform, userId: viewerWalkons.userId })
      .from(viewerWalkons);
    return new Set(rows.map((r) => `${r.platform}:${r.userId}`));
  });
  return ids.has(`${platform}:${userId}`);
}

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
