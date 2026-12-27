/**
 * Streamer friends, stored by platform user id (names change and can be imitated). They are picked
 * from people Croft has seen: seen_viewers (core writes it) and, if on, the chat log.
 */
import {
  chatMessages,
  type Database,
  pickableViewer,
  seenViewers,
  shoutoutFriends,
  withoutBots,
} from '@streamtool/db';
import { and, asc, eq, ilike, or } from 'drizzle-orm';

const MAX_MATCHES = 10;

export interface Person {
  platform: string;
  userId: string;
  username: string;
  displayName: string;
}

/** People whose display name or login contains `query`, without bots and own accounts. */
export async function findPeople(db: Database, query: string): Promise<Person[]> {
  const text = query.trim().replace(/^@/, '').slice(0, 40);
  if (!text) return [];
  const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  const found = new Map<string, Person>();
  for (const table of [seenViewers, chatMessages]) {
    const rows = await db
      .selectDistinctOn([table.platform, table.userId], {
        platform: table.platform,
        userId: table.userId,
        username: table.username,
        displayName: table.displayName,
      })
      .from(table)
      .where(
        and(
          table === seenViewers ? pickableViewer : undefined,
          or(ilike(table.displayName, like), ilike(table.username, like)),
        ),
      )
      .orderBy(table.platform, table.userId)
      .limit(MAX_MATCHES);
    for (const row of await withoutBots(db, rows)) {
      const key = `${row.platform}:${row.userId}`;
      if (!found.has(key)) {
        found.set(key, { ...row, displayName: row.displayName ?? row.username });
      }
    }
  }
  return [...found.values()].slice(0, MAX_MATCHES);
}

export function listFriends(db: Database) {
  return db.select().from(shoutoutFriends).orderBy(asc(shoutoutFriends.displayName));
}

/** false when Croft has never seen that id. */
export async function addFriend(db: Database, platform: string, userId: string): Promise<boolean> {
  for (const table of [seenViewers, chatMessages]) {
    const [row] = await db
      .select({ username: table.username, displayName: table.displayName })
      .from(table)
      .where(and(eq(table.platform, platform), eq(table.userId, userId)))
      .limit(1);
    if (!row) continue;
    await db
      .insert(shoutoutFriends)
      .values({
        platform,
        userId,
        username: row.username,
        displayName: row.displayName ?? row.username,
      })
      .onConflictDoNothing();
    return true;
  }
  return false;
}

export async function removeFriend(db: Database, id: number): Promise<void> {
  await db.delete(shoutoutFriends).where(eq(shoutoutFriends.id, id));
}

export async function isFriend(db: Database, platform: string, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: shoutoutFriends.id })
    .from(shoutoutFriends)
    .where(and(eq(shoutoutFriends.platform, platform), eq(shoutoutFriends.userId, userId)))
    .limit(1);
  return rows.length > 0;
}
