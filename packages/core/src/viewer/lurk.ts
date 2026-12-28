import { type Database, viewerLurkers } from '@streamtool/db';
import { Cached } from '@streamtool/shared';
import { and, asc, eq, gt, lt } from 'drizzle-orm';

/** A lurk older than this belongs to an earlier stream: no welcome back, not listed. */
export const LURK_MAX_MS = 12 * 60 * 60 * 1000;
export const MAX_LISTED_LURKERS = 20;

/** Who lurks now, so that a chat line of anybody else costs no query. */
const lurkers = new Cached<Set<string>>();

export async function isLurking(db: Database, platform: string, userId: string): Promise<boolean> {
  const ids = await lurkers.get(async () => {
    const rows = await db
      .select({ platform: viewerLurkers.platform, userId: viewerLurkers.userId })
      .from(viewerLurkers)
      .where(gt(viewerLurkers.since, new Date(Date.now() - LURK_MAX_MS)));
    return new Set(rows.map((r) => `${r.platform}:${r.userId}`));
  });
  return ids.has(`${platform}:${userId}`);
}

export async function startLurk(
  db: Database,
  lurker: {
    platform: string;
    userId: string;
    username: string;
    onScreen: boolean;
    at: Date;
  },
): Promise<void> {
  const { platform, userId, username, onScreen, at } = lurker;
  await db
    .insert(viewerLurkers)
    .values({ platform, userId, username, onScreen, since: at })
    .onConflictDoUpdate({
      target: [viewerLurkers.platform, viewerLurkers.userId],
      set: { username, onScreen, since: at },
    });
  lurkers.clear();
}

/**
 * Takes the viewer off the list if they started lurking before this message was sent (so the
 * !lurk message itself never counts as coming back). Returns how long they were away, or null.
 */
export async function endLurk(
  db: Database,
  platform: string,
  userId: string,
  messageAt: Date,
): Promise<number | null> {
  const [row] = await db
    .delete(viewerLurkers)
    .where(
      and(
        eq(viewerLurkers.platform, platform),
        eq(viewerLurkers.userId, userId),
        lt(viewerLurkers.since, messageAt),
      ),
    )
    .returning({ since: viewerLurkers.since });
  if (!row) return null;
  lurkers.clear();
  const away = messageAt.getTime() - row.since.getTime();
  return away > LURK_MAX_MS ? null : away;
}

export async function listLurkers(db: Database, now = new Date()) {
  return db
    .select({ name: viewerLurkers.username, since: viewerLurkers.since })
    .from(viewerLurkers)
    .where(
      and(
        eq(viewerLurkers.onScreen, true),
        gt(viewerLurkers.since, new Date(now.getTime() - LURK_MAX_MS)),
      ),
    )
    .orderBy(asc(viewerLurkers.since))
    .limit(MAX_LISTED_LURKERS);
}
