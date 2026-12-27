/** Whether the stream is live, from the sessions stream.online/offline open and close. */
import { type Database, streamSessions } from '@streamtool/db';
import { isNull, sql } from 'drizzle-orm';

/** When the current stream started (earliest platform to go live), or null while offline. */
export async function liveSince(db: Database): Promise<Date | null> {
  const [row] = await db
    .select({ since: sql<string | null>`min(${streamSessions.startedAt})` })
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt));
  return row?.since ? new Date(row.since) : null;
}

export async function isLive(db: Database): Promise<boolean> {
  return (await liveSince(db)) !== null;
}
