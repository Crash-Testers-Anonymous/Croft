/**
 * Who is watching, and what they are called. Used by core (chat and join events), the Twitch
 * service (its chatter list) and the dashboard (picking a viewer for a walk-on).
 */
import { and, desc, eq, notInArray, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { activeViewers, platformAccounts, viewerNames } from './schema.js';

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

export async function rememberViewers(db: Database, viewers: SeenViewer[]): Promise<void> {
  if (viewers.length === 0) return;
  await db
    .insert(viewerNames)
    .values(viewers)
    .onConflictDoUpdate({
      target: [viewerNames.platform, viewerNames.userId],
      set: {
        username: sql`excluded.username`,
        displayName: sql`excluded.display_name`,
        lastSeenAt: new Date(),
      },
    });
}

/** Most recently seen first, for the dashboard's picker. */
export async function listSeenViewers(db: Database, limit = 500) {
  return db.select().from(viewerNames).orderBy(desc(viewerNames.lastSeenAt)).limit(limit);
}

export const seenViewerLabel = (v: { platform: string; displayName: string }) =>
  `${v.displayName} (${v.platform})`;

/** Everyone matching what was typed: a display name, or a picker label "Name (platform)". */
export async function findSeenViewers(db: Database, typed: string) {
  const text = typed.trim().replace(/^@/, '').toLowerCase();
  if (!text) return [];
  const label = /^(.*) \((twitch|youtube|tiktok|kick)\)$/.exec(text);
  return db
    .select()
    .from(viewerNames)
    .where(
      label
        ? and(
            eq(sql`lower(${viewerNames.displayName})`, label[1]),
            eq(viewerNames.platform, label[2]),
          )
        : eq(sql`lower(${viewerNames.displayName})`, text),
    )
    .limit(10);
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
