/** Initial snapshots for the lurkers and viewer-of-the-month overlays. */
import {
  type Database,
  getMonthLeaders,
  previousMonth,
  type RankBasis,
  viewerLurkers,
  viewerMonth,
} from '@streamtool/db';
import { Cached } from '@streamtool/shared';
import { and, asc, eq, gt } from 'drizzle-orm';

// Same window and cap as core's lurk list (packages/core/src/viewer/lurk.ts).
const LURK_MAX_MS = 12 * 60 * 60 * 1000;

export async function getLurkerSnapshot(db: Database, now = new Date()) {
  const entries = await db
    .select({ name: viewerLurkers.username })
    .from(viewerLurkers)
    .where(
      and(
        eq(viewerLurkers.onScreen, true),
        gt(viewerLurkers.since, new Date(now.getTime() - LURK_MAX_MS)),
      ),
    )
    .orderBy(asc(viewerLurkers.since))
    .limit(20);
  return { entries };
}

type Leaders = Awaited<ReturnType<typeof getMonthLeaders>>;
const LEADERS_MS = 60_000;
const leaders = new Map<string, Cached<Leaders>>();

/** Adds up a month of points, and every open overlay asks for it: once a minute is enough. */
function monthLeaders(db: Database, month: string, basis: RankBasis): Promise<Leaders> {
  const key = `${month} ${basis}`;
  const cached = leaders.get(key) ?? new Cached<Leaders>(LEADERS_MS);
  leaders.set(key, cached);
  return cached.get(() => getMonthLeaders(db, month, basis));
}

export async function getPodiumSnapshot(
  db: Database,
  options: { month: 'current' | 'previous'; basis: RankBasis },
  now = new Date(),
) {
  const current = viewerMonth(now);
  const month = options.month === 'previous' ? previousMonth(current) : current;
  const best = await monthLeaders(db, month, options.basis);
  return {
    month,
    entries: best.map((e) => ({
      username: e.username,
      value: options.basis === 'hours' ? Math.floor(e.minutes / 6) / 10 : e.points,
    })),
  };
}
