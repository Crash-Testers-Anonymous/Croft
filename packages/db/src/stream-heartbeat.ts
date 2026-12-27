/**
 * A stream_sessions row only proves a channel is live while someone keeps seeing it live: a
 * stream.offline missed while a service was down would otherwise leave it open for ever.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from './client.js';
import { streamSessions } from './schema.js';

/** Several missed heartbeats (Twitch checks every 3 minutes, YouTube backs off on quota). */
export const SESSION_STALE_MS = 30 * 60_000;

export function isSessionStale(lastSeenAt: Date | null | undefined, now = Date.now()): boolean {
  return !!lastSeenAt && now - lastSeenAt.getTime() > SESSION_STALE_MS;
}

/** "This platform is live right now." Does nothing when it has no open session. */
export async function touchStreamSession(db: Database, platform: string): Promise<void> {
  await db
    .update(streamSessions)
    .set({ lastSeenAt: new Date() })
    .where(and(eq(streamSessions.platform, platform), isNull(streamSessions.endedAt)));
}
