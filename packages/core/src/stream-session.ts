/**
 * "Is the channel live, and since when" across all platforms. One broadcast may be live on several
 * platforms at once; each has its own stream_sessions row (repo/sessions.ts).
 */
import { type Database, isSessionStale, streamSessions } from '@streamtool/db';
import { resetFirstTimeChatters } from '@streamtool/shared';
import { isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';

export interface LiveSession {
  /** Earliest start among the platforms live now. */
  startedAt: Date;
  platforms: string[];
  sessionIds: number[];
}

/** A missed stream.offline leaves a row open; after this long it no longer blocks a new session. */
const STALE_SESSION_MS = 24 * 60 * 60 * 1000;

/** null when no platform is live. */
export async function getLiveSession(db: Database): Promise<LiveSession | null> {
  const open = await db
    .select({
      id: streamSessions.id,
      platform: streamSessions.platform,
      startedAt: streamSessions.startedAt,
      lastSeenAt: streamSessions.lastSeenAt,
    })
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt));
  const rows = open.filter((r) => !isSessionStale(r.lastSeenAt));
  if (rows.length === 0) return null;
  return {
    startedAt: new Date(Math.min(...rows.map((r) => r.startedAt.getTime()))),
    platforms: [...new Set(rows.map((r) => r.platform))],
    sessionIds: rows.map((r) => r.id),
  };
}

export async function isLive(db: Database, platform?: string): Promise<boolean> {
  const session = await getLiveSession(db);
  if (!session) return false;
  return platform ? session.platforms.includes(platform) : true;
}

/**
 * Call on stream.online, before the event's own session row is written. Forgets who has chatted
 * only when this starts a new broadcast: not for a second platform joining, and not when a
 * connector restarts and reports "online" again mid-stream.
 */
export async function startChatSessionIfNew(
  db: Database,
  redis: Redis,
  now = Date.now(),
): Promise<boolean> {
  const session = await getLiveSession(db);
  if (session && now - session.startedAt.getTime() < STALE_SESSION_MS) return false;
  await resetFirstTimeChatters(redis);
  return true;
}
