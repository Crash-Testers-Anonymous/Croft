/**
 * End-credits overlay (D6) snapshot builder — SogeBot-parity shape (see
 * https://github.com/sogebot/sogeBot/blob/master/src/overlays/credits.ts, the reference this was
 * modeled on): an all-time points leaderboard PLUS a per-session recap (top chatters this stream,
 * recent subs/gifts/cheers/donations this stream), all computed live from existing tables
 * (loyalty_points, chat_messages, events, stream_sessions) rather than a new event-tracking table
 * — unlike first-time-chatter tracking, nothing here needs a hot-path write on every event, so a
 * read-time aggregation at overlay-load time is the simpler, sufficient approach.
 *
 * "This session" = the most recently STARTED stream_sessions row for a given platform (which may
 * still be open, endedAt IS NULL, if the overlay is loaded mid-stream) — same definition
 * analytics/page.tsx's recap already uses. If no session has ever been recorded for that platform
 * (chat/event logging never enabled, or a fresh install), the per-session sections come back
 * empty rather than erroring; the all-time points leaderboard still works regardless, since it
 * doesn't depend on session tracking at all.
 */
import {
  chatMessages,
  creditsConfig,
  type Database,
  events,
  loyaltyPoints,
  streamSessions,
} from '@streamtool/db';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';

const CONFIG_ROW_ID = 1;

export interface CreditsConfig {
  topPointsCount: number;
  topChattersCount: number;
  recentSupportersCount: number;
  scrollSpeedPxPerSec: number;
}

export async function getCreditsConfig(db: Database): Promise<CreditsConfig> {
  const [row] = await db.select().from(creditsConfig).where(eq(creditsConfig.id, CONFIG_ROW_ID));
  if (row) return row;
  // Race-safe first-read insert, same onConflictDoNothing dance as tip-cup.ts's getTipCupConfig.
  await db
    .insert(creditsConfig)
    .values({ id: CONFIG_ROW_ID })
    .onConflictDoNothing({ target: creditsConfig.id });
  const [created] = await db
    .select()
    .from(creditsConfig)
    .where(eq(creditsConfig.id, CONFIG_ROW_ID));
  return created;
}

export async function updateCreditsConfig(
  db: Database,
  patch: Partial<CreditsConfig>,
): Promise<CreditsConfig> {
  await getCreditsConfig(db); // ensure the row exists before updating it
  const [row] = await db
    .update(creditsConfig)
    .set(patch)
    .where(eq(creditsConfig.id, CONFIG_ROW_ID))
    .returning();
  return row;
}

export interface TopPointsEntry {
  platform: string;
  username: string;
  balance: number;
}

export interface TopChatterEntry {
  username: string;
  messageCount: number;
}

export interface SupporterEvent {
  type: string;
  platform: string;
  username: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface CreditsSnapshot {
  config: CreditsConfig;
  topPoints: TopPointsEntry[];
  session: {
    platform: string;
    startedAt: string;
  } | null;
  topChatters: TopChatterEntry[];
  recentSupporters: SupporterEvent[];
}

/** Event types that count as "a supporter did a supporter thing this session" for the credits
 * roll's recent-activity section — same financial+social set the tip-cup overlay and analytics
 * recap already treat as noteworthy, plus follow (SogeBot's own credits.ts includes follows in
 * its EventList feed). */
const SUPPORTER_EVENT_TYPES = [
  'follow',
  'subscribe',
  'subscribe.gift',
  'subscribe.milestone',
  'cheer',
  'superchat',
  'gift',
  'donation',
  'raid',
] as const;

/** Finds the most recently started session across ALL platforms — a multi-platform streamer's
 * credits roll should reflect whichever stream is (or most recently was) live, not always
 * 'twitch'. If several platforms are live simultaneously, the most recently started one wins;
 * good enough for a roll that's meant to run once at the end of a broadcast, not a live multi-
 * platform merge. */
async function findMostRecentSession(
  db: Database,
): Promise<{ id: number; platform: string; startedAt: Date } | null> {
  const [row] = await db
    .select({
      id: streamSessions.id,
      platform: streamSessions.platform,
      startedAt: streamSessions.startedAt,
    })
    .from(streamSessions)
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  return row ?? null;
}

/** PayPal donors recorded before names were cut to the first one still have their full legal
 * name in the database; this tokenless route never shows it. */
export function publicName(platform: string, username: string): string {
  return platform === 'paypal' ? (username.trim().split(/\s+/)[0] ?? username) : username;
}

export async function getCreditsSnapshot(db: Database): Promise<CreditsSnapshot> {
  const config = await getCreditsConfig(db);

  const topPointsRows = await db
    .select({
      platform: loyaltyPoints.platform,
      username: loyaltyPoints.username,
      balance: loyaltyPoints.balance,
    })
    .from(loyaltyPoints)
    .orderBy(desc(loyaltyPoints.balance))
    .limit(config.topPointsCount);

  const session = await findMostRecentSession(db);

  let topChatters: TopChatterEntry[] = [];
  let recentSupporters: SupporterEvent[] = [];

  // topChatters/recentSupporters read chat_messages/events, which are ONLY populated when the
  // Settings page's chatLoggingEnabled/eventLoggingEnabled opt-ins are on (see
  // packages/core/src/logging.ts) — a streamer who hasn't enabled logging gets an empty roll for
  // these two sections (not an error), while topPoints above still works regardless, since
  // loyalty_points is written unconditionally by the points-award pipeline, not gated by logging.
  if (session) {
    topChatters = await db
      .select({
        username: chatMessages.username,
        messageCount: sql<number>`count(*)`.mapWith(Number),
      })
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, session.id))
      .groupBy(chatMessages.username)
      .orderBy(desc(sql`count(*)`))
      .limit(config.topChattersCount);

    const supporterRows = await db
      .select({
        type: events.type,
        platform: events.platform,
        username: events.sourceUsername,
        data: events.data,
        createdAt: events.createdAt,
      })
      .from(events)
      .where(
        and(
          inArray(events.type, [...SUPPORTER_EVENT_TYPES]),
          gte(events.createdAt, session.startedAt),
        ),
      )
      .orderBy(desc(events.createdAt))
      .limit(config.recentSupportersCount);

    recentSupporters = supporterRows.map((r) => ({
      type: r.type,
      platform: r.platform,
      username: publicName(r.platform, r.username ?? 'anonymous'),
      data: r.data ?? {},
      createdAt: r.createdAt.toISOString(),
    }));
  }

  return {
    config,
    topPoints: topPointsRows.map((r) => ({ ...r, username: publicName(r.platform, r.username) })),
    session: session
      ? { platform: session.platform, startedAt: session.startedAt.toISOString() }
      : null,
    topChatters,
    recentSupporters,
  };
}
