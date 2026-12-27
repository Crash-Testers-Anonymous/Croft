/** The running ad break, so the countdown overlay is right after a reload or reconnect. */
import { type Database, schema } from '@streamtool/db';
import { desc } from 'drizzle-orm';

export async function getAdBreakSnapshot(db: Database, now = Date.now()) {
  const [ad] = await db
    .select()
    .from(schema.adBreaks)
    .orderBy(desc(schema.adBreaks.startedAt))
    .limit(1);
  if (!ad || ad.endedAt || ad.endsAt.getTime() <= now) return null;
  return {
    secondsLeft: Math.ceil((ad.endsAt.getTime() - now) / 1000),
    durationSeconds: ad.durationSeconds,
  };
}
