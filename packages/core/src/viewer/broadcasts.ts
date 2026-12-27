/**
 * A broadcast ("stream") is one or more stream_sessions that overlap or nearly touch: two
 * platforms in one stream, or a dropped connection, count once. Streaks count these, not days.
 */
import { type Database, isSessionStale, streamSessions } from '@streamtool/db';
import { desc } from 'drizzle-orm';

/** A platform joining, or coming back, within this long belongs to the same broadcast. */
export const SAME_BROADCAST_GAP_MS = 30 * 60 * 1000;
/** No session counts for longer than this, so a missed stream.offline cannot run on for days. */
export const MAX_SESSION_MS = 24 * 60 * 60 * 1000;

export interface SessionSpan {
  startedAt: Date;
  endedAt: Date | null;
  platform?: string;
  lastSeenAt?: Date | null;
}

export interface Broadcast {
  start: Date;
  end: Date;
  live: boolean;
  platforms: string[];
}

export function toBroadcasts(sessions: SessionSpan[], now = new Date()): Broadcast[] {
  const out: Broadcast[] = [];
  const sorted = [...sessions].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  for (const s of sorted) {
    const cap = s.startedAt.getTime() + MAX_SESSION_MS;
    // A missed stream.offline: the session ends where it was last seen alive.
    const stale = s.endedAt === null && isSessionStale(s.lastSeenAt, now.getTime());
    const endedAt = stale ? s.lastSeenAt : s.endedAt;
    const live = !endedAt && now.getTime() < cap;
    // Capped either way: a row closed days late must not swallow the streams in between.
    const end = new Date(Math.min(endedAt?.getTime() ?? now.getTime(), cap));
    const last = out.at(-1);
    if (last && s.startedAt.getTime() <= last.end.getTime() + SAME_BROADCAST_GAP_MS) {
      if (end > last.end) last.end = end;
      last.live ||= live;
      if (s.platform && !last.platforms.includes(s.platform)) last.platforms.push(s.platform);
    } else {
      out.push({ start: s.startedAt, end, live, platforms: s.platform ? [s.platform] : [] });
    }
  }
  return out;
}

/**
 * The broadcast running now and the one before it on the viewer's platform; current is null when
 * offline. A platform with no sessions at all (Kick) counts every broadcast.
 */
export async function getBroadcastPair(
  db: Database,
  now = new Date(),
  platform?: string,
): Promise<{ current: Broadcast | null; previous: Broadcast | null }> {
  const rows = await db
    .select({
      platform: streamSessions.platform,
      startedAt: streamSessions.startedAt,
      endedAt: streamSessions.endedAt,
      lastSeenAt: streamSessions.lastSeenAt,
    })
    .from(streamSessions)
    .orderBy(desc(streamSessions.startedAt))
    .limit(200);
  return pairFor(toBroadcasts(rows, now), platform);
}

export function pairFor(
  all: Broadcast[],
  platform?: string,
): { current: Broadcast | null; previous: Broadcast | null } {
  const last = all.at(-1);
  const current = last?.live ? last : null;
  const before = current ? all.slice(0, -1) : all;
  const own = before.filter((b) => platform && b.platforms.includes(platform));
  return { current, previous: (own.length > 0 ? own : before).at(-1) ?? null };
}
