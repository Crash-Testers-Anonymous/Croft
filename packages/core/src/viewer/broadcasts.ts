/**
 * A broadcast ("stream") is one or more stream_sessions that overlap or nearly touch: two
 * platforms in one stream, or a dropped connection, count once. Streaks count these, not days.
 */
import { type Database, streamSessions } from '@streamtool/db';
import { desc } from 'drizzle-orm';

/** A platform joining, or coming back, within this long belongs to the same broadcast. */
export const SAME_BROADCAST_GAP_MS = 30 * 60 * 1000;
/** No session counts for longer than this, so a missed stream.offline cannot run on for days. */
export const MAX_SESSION_MS = 24 * 60 * 60 * 1000;

export interface SessionSpan {
  startedAt: Date;
  endedAt: Date | null;
}

export interface Broadcast {
  start: Date;
  end: Date;
  live: boolean;
}

export function toBroadcasts(sessions: SessionSpan[], now = new Date()): Broadcast[] {
  const out: Broadcast[] = [];
  const sorted = [...sessions].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  for (const s of sorted) {
    const cap = s.startedAt.getTime() + MAX_SESSION_MS;
    const live = s.endedAt === null && now.getTime() < cap;
    // Capped either way: a row closed days late must not swallow the streams in between.
    const end = new Date(Math.min(s.endedAt?.getTime() ?? now.getTime(), cap));
    const last = out.at(-1);
    if (last && s.startedAt.getTime() <= last.end.getTime() + SAME_BROADCAST_GAP_MS) {
      if (end > last.end) last.end = end;
      last.live ||= live;
    } else {
      out.push({ start: s.startedAt, end, live });
    }
  }
  return out;
}

/** The broadcast running now and the one before it; current is null when offline. */
export async function getBroadcastPair(
  db: Database,
  now = new Date(),
): Promise<{ current: Broadcast | null; previous: Broadcast | null }> {
  const rows = await db
    .select({ startedAt: streamSessions.startedAt, endedAt: streamSessions.endedAt })
    .from(streamSessions)
    .orderBy(desc(streamSessions.startedAt))
    .limit(200);
  const all = toBroadcasts(rows, now);
  const last = all.at(-1);
  if (!last?.live) return { current: null, previous: last ?? null };
  return { current: last, previous: all.at(-2) ?? null };
}
