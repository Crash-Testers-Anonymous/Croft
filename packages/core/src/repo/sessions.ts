/**
 * Stream sessions (referenced by chatMessages.sessionId; drives the Analytics recap page). Split
 * out of what used to be one 924-line repo.ts — see this directory's own index.ts (repo.ts) for
 * the split rationale.
 *
 * One open (endedAt IS NULL) session per platform at a time. stream.online opens a new one;
 * stream.offline closes whichever is currently open for that platform. A stray/duplicate
 * stream.online while one is already open for that platform is treated as a no-op rather than
 * opening a second concurrent session — connectors can and do re-fire this on reconnect (see
 * youtube's poller and twitch's EventSub resubscribe path).
 */
import { type Database, isSessionStale, streamSessions, touchStreamSession } from '@streamtool/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

export async function getOpenSessionId(db: Database, platform: string): Promise<number | null> {
  const [row] = await db
    .select({ id: streamSessions.id })
    .from(streamSessions)
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)))
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  return row?.id ?? null;
}

/** For the !uptime chat command — when this platform has no open session, returns null (streamer
 * is offline there, or session tracking just hasn't caught up yet). */
export async function getOpenSessionStartedAt(
  db: Database,
  platform: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ startedAt: streamSessions.startedAt, lastSeenAt: streamSessions.lastSeenAt })
    .from(streamSessions)
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)))
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  return row && !isSessionStale(row.lastSeenAt) ? row.startedAt : null;
}

/** Returns the (possibly newly created) open session id for this platform. `at`: when it went live. */
export async function startStreamSession(
  db: Database,
  platform: string,
  at = new Date(),
): Promise<number> {
  const [open] = await db
    .select({ id: streamSessions.id, lastSeenAt: streamSessions.lastSeenAt })
    .from(streamSessions)
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)))
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  if (open && !isSessionStale(open.lastSeenAt)) {
    await touchStreamSession(db, platform);
    return open.id;
  }
  // A leftover from a missed stream.offline ends where it was last seen; this is a new stream.
  if (open) {
    await db
      .update(streamSessions)
      .set({ endedAt: open.lastSeenAt })
      .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)));
  }
  const [row] = await db
    .insert(streamSessions)
    .values({ platform, startedAt: at })
    .returning({ id: streamSessions.id });
  return row.id;
}

export async function endStreamSession(
  db: Database,
  platform: string,
  at = new Date(),
): Promise<void> {
  await db
    .update(streamSessions)
    .set({ endedAt: sql`GREATEST(${streamSessions.startedAt}, ${at.toISOString()}::timestamptz)` })
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)));
}

export async function bumpSessionPeakViewers(
  db: Database,
  platform: string,
  viewerCount: number,
): Promise<void> {
  await db
    .update(streamSessions)
    .set({
      peakViewers: sql`GREATEST(${streamSessions.peakViewers}, ${viewerCount})`,
      // TikTok's running viewer count is also its sign that the stream is still live.
      lastSeenAt: new Date(),
    })
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)));
}
