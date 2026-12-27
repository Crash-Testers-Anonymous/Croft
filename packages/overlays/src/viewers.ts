/** Initial snapshots for the lurkers and viewer-of-the-month overlays. */
import {
  type Database,
  getMonthLeaders,
  previousMonth,
  type RankBasis,
  viewerLurkers,
  viewerMonth,
} from '@streamtool/db';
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

export async function getPodiumSnapshot(
  db: Database,
  options: { month: 'current' | 'previous'; basis: RankBasis },
  now = new Date(),
) {
  const current = viewerMonth(now);
  const month = options.month === 'previous' ? previousMonth(current) : current;
  const leaders = await getMonthLeaders(db, month, options.basis);
  return {
    month,
    entries: leaders.map((e) => ({
      username: e.username,
      value: options.basis === 'hours' ? Math.floor(e.minutes / 6) / 10 : e.points,
    })),
  };
}
