/**
 * Who is watching, and what they are called. Used by core (chat and join events), the Twitch
 * service (its chatter list) and the dashboard (picking a viewer for a walk-on).
 */
import { and, desc, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { activeViewers, platformAccounts, seenViewers } from './schema.js';

/** Well-known chat bots: no watch time, no walk-on. Lower case logins. */
const KNOWN_BOTS = new Set([
  'nightbot',
  'streamelements',
  'streamlabs',
  'moobot',
  'fossabot',
  'wizebot',
  'sery_bot',
  'soundalerts',
  'commanderroot',
  'kofistreambot',
  'pokemoncommunitygame',
  'botrix',
]);

export interface SeenViewer {
  platform: string;
  userId: string;
  username: string;
  displayName: string;
}

/** True for a known bot, or one of the streamer's own connected accounts. */
export async function viewerBotFilter(
  db: Database,
  platform: string,
): Promise<(userId: string, username: string) => boolean> {
  const own = await db
    .select({ id: platformAccounts.externalUserId, username: platformAccounts.username })
    .from(platformAccounts)
    .where(and(eq(platformAccounts.platform, platform), eq(platformAccounts.enabled, true)));
  return (userId, username) => {
    const name = username.toLowerCase();
    return (
      KNOWN_BOTS.has(name) ||
      own.some(
        (a) =>
          // Kick ids carry a "kick:" prefix in events.
          (!!a.id && (userId === a.id || userId === `${platform}:${a.id}`)) ||
          (!!a.username && name === a.username.toLowerCase()),
      )
    );
  };
}

/**
 * The one writer of seen_viewers. firstSeenAt is set once and never moved, and privileged is only
 * ever switched on, so a viewer cannot become "known" to the panic button by coming back during
 * the same wave. Bots and own accounts are stored too (the panic button must know them); the
 * pickers leave them out.
 */
export async function rememberViewers(
  db: Database,
  viewers: (SeenViewer & { at?: Date; privileged?: boolean })[],
  { at = new Date(), privileged = false } = {},
): Promise<void> {
  if (viewers.length === 0) return;
  // Always in the same order, so two batches with the same viewers cannot block each other.
  const order = (v: SeenViewer) => `${v.platform}:${v.userId || v.username}`;
  const sorted = [...viewers].sort((a, b) => (order(a) < order(b) ? -1 : 1));
  // Postgres refuses this character, and with it everyone else in the statement.
  const clean = (text: string) => text.replaceAll('\0', '').slice(0, 255);
  await db
    .insert(seenViewers)
    .values(
      sorted.map((v) => ({
        platform: v.platform,
        userId: clean(v.userId || v.username),
        username: clean(v.username),
        displayName: v.userId ? clean(v.displayName || v.username) : null,
        firstSeenAt: v.at ?? at,
        lastSeenAt: v.at ?? at,
        privileged: v.privileged ?? privileged,
      })),
    )
    .onConflictDoUpdate({
      target: [seenViewers.platform, seenViewers.userId],
      set: {
        username: sql`excluded.username`,
        displayName: sql`excluded.display_name`,
        lastSeenAt: sql`excluded.last_seen_at`,
        privileged: sql`${seenViewers.privileged} OR excluded.privileged`,
      },
    });
}

/** Where a viewer can be picked: donation services are not a chat. */
const CHAT_PLATFORMS = ['twitch', 'youtube', 'tiktok', 'kick'];

/** For a seen_viewers query: only rows that name a real viewer. */
export const pickableViewer = and(
  inArray(seenViewers.platform, CHAT_PLATFORMS),
  isNotNull(seenViewers.displayName),
);

/** Leaves out bots and the streamer's own accounts. */
export async function withoutBots<T extends { platform: string; userId: string; username: string }>(
  db: Database,
  viewers: T[],
): Promise<T[]> {
  const filters = new Map<string, Awaited<ReturnType<typeof viewerBotFilter>>>();
  for (const { platform } of viewers) {
    if (!filters.has(platform)) filters.set(platform, await viewerBotFilter(db, platform));
  }
  return viewers.filter((v) => !filters.get(v.platform)?.(v.userId, v.username));
}

const seenColumns = {
  id: seenViewers.id,
  platform: seenViewers.platform,
  userId: seenViewers.userId,
  username: seenViewers.username,
  displayName: sql<string>`${seenViewers.displayName}`,
  lastSeenAt: seenViewers.lastSeenAt,
};

/** Most recently seen first, for the dashboard's picker. */
export async function listSeenViewers(db: Database, limit = 500) {
  const rows = await db
    .select(seenColumns)
    .from(seenViewers)
    .where(pickableViewer)
    .orderBy(desc(seenViewers.lastSeenAt))
    .limit(limit);
  return withoutBots(db, rows);
}

export const seenViewerLabel = (v: { platform: string; displayName: string }) =>
  `${v.displayName} (${v.platform})`;

/** Everyone matching what was typed: a display name, or a picker label "Name (platform)". */
export async function findSeenViewers(db: Database, typed: string) {
  const text = typed.trim().replace(/^@/, '').toLowerCase();
  if (!text) return [];
  const label = /^(.*) \((twitch|youtube|tiktok|kick)\)$/.exec(text);
  const rows = await db
    .select(seenColumns)
    .from(seenViewers)
    .where(
      and(
        pickableViewer,
        eq(sql`lower(${seenViewers.displayName})`, label ? label[1] : text),
        label ? eq(seenViewers.platform, label[2]) : undefined,
      ),
    )
    .limit(10);
  return withoutBots(db, rows);
}

/**
 * Makes active_viewers for one platform match a full list of who is in chat (Twitch's Get
 * Chatters). An empty list clears it, so nobody earns while offline.
 */
export async function replaceChatters(
  db: Database,
  platform: string,
  chatters: Omit<SeenViewer, 'platform'>[],
): Promise<number> {
  const isBot = await viewerBotFilter(db, platform);
  const present = chatters
    .filter((c) => c.userId && !isBot(c.userId, c.username))
    .map((c) => ({ ...c, platform }));
  const ids = present.map((c) => c.userId);
  await db
    .delete(activeViewers)
    .where(
      and(
        eq(activeViewers.platform, platform),
        ids.length > 0 ? notInArray(activeViewers.userId, ids) : undefined,
      ),
    );
  // In batches: a big channel would go past Postgres's parameter limit in one statement.
  for (let i = 0; i < present.length; i += 1000) {
    const batch = present.slice(i, i + 1000);
    await db
      .insert(activeViewers)
      .values(batch.map(({ userId, username }) => ({ platform, userId, username })))
      .onConflictDoUpdate({
        target: [activeViewers.platform, activeViewers.userId],
        set: { lastSeenAt: new Date(), username: sql`excluded.username` },
      });
    await rememberViewers(db, batch);
  }
  return present.length;
}
