/** Taking support off the screen after moderation, and clearing out old rows. */
import { countedEvents, type Database, supportEvents } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { and, eq, lt, sql } from 'drizzle-orm';

/** When a ban or timeout stops applying; null for good. Shapes: Twitch chat `durationSeconds`,
 * Twitch EventSub `endsAt`, YouTube (a 'ban' event) `banDurationSeconds`. */
export function hideUntil(event: StreamEvent): Date | null {
  const { endsAt, durationSeconds, banDurationSeconds } = event.data;
  if (typeof endsAt === 'string') return new Date(endsAt);
  const seconds = Number(durationSeconds ?? banDurationSeconds ?? 0);
  return seconds > 0 ? new Date(Date.parse(event.timestamp) + seconds * 1000) : null;
}

const FOR_GOOD = new Date('9999-12-31T00:00:00Z');

/** Handles bans, timeouts and deleted messages; true when the event was one. A banned viewer
 * leaves the on-screen lists, a timed-out one until it ends, and both come back with an unban. Their
 * support still counts.
 * `changed` runs again when a timeout ends. */
export async function moderate(
  db: Database,
  event: StreamEvent,
  changed: () => void,
): Promise<boolean> {
  if (event.type === 'message.delete') {
    const id = event.data.deletedMessageId ?? event.data.messageId;
    if (typeof id === 'string' && id) {
      await db
        .update(supportEvents)
        .set({ hidden: true })
        .where(eq(supportEvents.eventId, `${event.platform}:${id}`));
    }
    return true;
  }
  const lifted = event.type === 'unban';
  if (!lifted && event.type !== 'ban' && event.type !== 'timeout') return false;
  if (!event.source.userId) return true;
  const until = lifted ? null : hideUntil(event);
  await db
    .update(supportEvents)
    // Not `hidden`: that is for deleted messages, which an unban does not bring back.
    .set({ hiddenUntil: lifted ? null : (until ?? FOR_GOOD) })
    .where(
      and(
        eq(supportEvents.platform, event.platform),
        eq(supportEvents.userId, event.source.userId),
      ),
    );
  const wait = until ? until.getTime() - Date.now() : 0;
  if (wait > 0 && wait < 2_147_000_000) setTimeout(changed, wait + 1000).unref();
  return true;
}

/** Two calendar months: what month totals need. */
const KEEP_DAYS = 62;
/** Rows per kind the lists and latest labels may still need. */
const KEEP_PER_KIND = 100;

/** Deletes old rows nothing reads any more. Kept: the newest of each kind, tips, superchats, bits
 * and gifted subs (the all-time top labels), and whatever a follower or sub goal still counts. */
export async function pruneSupport(db: Database, now = Date.now()): Promise<void> {
  const before = new Date(now - KEEP_DAYS * 86_400_000);
  await db.execute(sql`
    DELETE FROM support_events s
    WHERE s.occurred_at < ${before.toISOString()}
      AND s.kind NOT IN ('tip', 'superchat', 'bits', 'gift_sub')
      AND s.id NOT IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (PARTITION BY kind ORDER BY id DESC) AS n
          FROM support_events WHERE NOT hidden
        ) newest WHERE n <= ${KEEP_PER_KIND}
      )
      AND NOT EXISTS (
        SELECT 1 FROM goal_state g
        WHERE g.kind = s.kind AND g.kind IN ('follow', 'sub') AND s.id > g.after_id
      )`);
  await db.delete(countedEvents).where(lt(countedEvents.countedAt, before));
}
