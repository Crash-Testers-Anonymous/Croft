/**
 * Whether a late event (docs/redis-streams-migration.md section 4) has been overtaken by a newer one.
 * Compared with what the database holds, so it also counts after a restart.
 */
import { adBreaks, type Database, streamSessions } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { and, eq, gt } from 'drizzle-orm';
import { removedSince } from './repo/chat-features.js';
import { changedSince } from './repo/variables.js';

export const eventTime = (event: Pick<StreamEvent, 'timestamp'>): Date => {
  const at = new Date(event.timestamp);
  return Number.isNaN(at.getTime()) ? new Date() : at;
};

/** Variables with what a platform reported last, and when. */
export const streamStateKey = (platform: string) => `stream_state:${platform}`;
export const categoryKey = (platform: string) => `current_game:${platform}`;

/** Why the event must not take effect any more, or null. */
export async function whyOutdated(db: Database, event: StreamEvent): Promise<string | null> {
  const at = eventTime(event);
  const any = async (query: PromiseLike<unknown[]>) => (await query).length > 0;
  const sessions = (newer: Parameters<typeof and>[0]) =>
    db
      .select({ id: streamSessions.id })
      .from(streamSessions)
      .where(and(eq(streamSessions.platform, event.platform), newer))
      .limit(1);
  const stateChanged = () => changedSince(db, streamStateKey(event.platform), at);
  switch (event.type) {
    // The sessions, and the platform's last change: an online that found its session open, or an
    // offline that found none, leaves no other trace.
    case 'stream.online':
      return (await any(sessions(gt(streamSessions.endedAt, at)))) || (await stateChanged())
        ? 'the stream went online or offline again'
        : null;
    case 'stream.offline':
      return (await any(sessions(gt(streamSessions.startedAt, at)))) || (await stateChanged())
        ? 'the stream went online or offline again'
        : null;
    case 'ad.begin': {
      const began = Date.parse(String(event.data.startedAt ?? '')) || at.getTime();
      const over = began + Number(event.data.durationSeconds) * 1000 <= Date.now();
      return over ? 'the ad break is over' : null;
    }
    case 'ad.end':
      return (await any(
        db.select({ id: adBreaks.id }).from(adBreaks).where(gt(adBreaks.startedAt, at)).limit(1),
      ))
        ? 'a new ad break began'
        : null;
    case 'stream.category_change':
      return (await changedSince(db, categoryKey(event.platform), at))
        ? 'the category was changed again'
        : null;
    case 'chat.message':
    case 'chat.command':
      return (await removedSince(db, event, at)) ? 'the message was removed from chat' : null;
    default:
      return null;
  }
}
