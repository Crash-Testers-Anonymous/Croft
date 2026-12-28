/** Stream avatars: who is on screen, what they wear, and whether they accept hugs. */
import { avatarProfiles, type Database, notHidden } from '@streamtool/db';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { spendLoyaltyPoints } from './loyalty.js';
import type { Viewer } from './screen.js';

export type AvatarProfile = typeof avatarProfiles.$inferSelect;

const presentSince = (idleMinutes: number, now: Date) =>
  gt(avatarProfiles.lastSeenAt, new Date(now.getTime() - idleMinutes * 60_000));

/** Records that a viewer just chatted and returns their character. */
export async function seeAvatar(
  db: Database,
  viewer: Viewer,
  displayName: string,
  now = new Date(),
): Promise<AvatarProfile> {
  const [row] = await seeAvatars(db, [{ ...viewer, displayName }], now);
  return row;
}

export async function seeAvatars(
  db: Database,
  viewers: (Viewer & { displayName: string })[],
  now = new Date(),
): Promise<AvatarProfile[]> {
  if (viewers.length === 0) return [];
  // Always in the same order, so two writes with the same viewers cannot block each other.
  const order = (v: Viewer) => `${v.platform}:${v.userId}`;
  const sorted = [...viewers].sort((a, b) => (order(a) < order(b) ? -1 : 1));
  // Postgres refuses this character, and with it everyone else in the statement.
  const clean = (text: string) => text.replaceAll('\0', '').slice(0, 255);
  return db
    .insert(avatarProfiles)
    .values(
      sorted.map((v) => ({
        platform: v.platform,
        userId: v.userId,
        username: clean(v.username),
        displayName: clean(v.displayName),
        lastSeenAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [avatarProfiles.platform, avatarProfiles.userId],
      set: {
        username: sql`excluded.username`,
        displayName: sql`excluded.display_name`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
    })
    .returning();
}

// Who was seen a moment ago, so that their next chat line needs no query. Hiding a viewer and a new
// outfit take them out.
const SEEN_FRESH_MS = 20_000;
const seen = new Map<string, { profile: AvatarProfile; until: number }>();
let forgotten = 0;

/** The character of a viewer who was seen a moment ago under this name. */
export function recentAvatar(viewer: Viewer, displayName: string): AvatarProfile | null {
  const found = seen.get(`${viewer.platform}:${viewer.userId}`);
  if (!found || Date.now() >= found.until || found.profile.displayName !== displayName) return null;
  return found.profile;
}

/** Remembers what `read` finds. When somebody was hidden or changed meanwhile it reads again. */
export async function rememberAvatars(
  read: () => Promise<AvatarProfile[]>,
  tries = 3,
): Promise<AvatarProfile[]> {
  const before = forgotten;
  const profiles = await read();
  if (before !== forgotten) return tries > 1 ? rememberAvatars(read, tries - 1) : profiles;
  if (seen.size > 20_000) seen.clear();
  const until = Date.now() + SEEN_FRESH_MS;
  for (const profile of profiles)
    seen.set(`${profile.platform}:${profile.userId}`, { profile, until });
  return profiles;
}

export function forgetAvatar(platform: string, viewer: { userId: string; username: string }): void {
  forgotten++;
  seen.delete(`${platform}:${viewer.userId}`);
  const name = viewer.username.toLowerCase();
  for (const [key, { profile }] of seen) {
    if (profile.platform === platform && profile.username.toLowerCase() === name) seen.delete(key);
  }
}

export function forgetAllAvatars(): void {
  forgotten++;
  seen.clear();
}

export async function avatarsOnScreen(
  db: Database,
  idleMinutes: number,
  max: number,
  now = new Date(),
): Promise<AvatarProfile[]> {
  return db
    .select()
    .from(avatarProfiles)
    .where(and(presentSince(idleMinutes, now), notHidden(avatarProfiles, now)))
    .orderBy(desc(avatarProfiles.lastSeenAt))
    .limit(max);
}

/** The character of `username` if it is taking part right now. */
export async function findPresentAvatar(
  db: Database,
  platform: string,
  username: string,
  idleMinutes: number,
  now = new Date(),
): Promise<AvatarProfile | null> {
  const name = username.replace(/^@/, '').toLowerCase();
  const [row] = await db
    .select()
    .from(avatarProfiles)
    .where(
      and(
        eq(avatarProfiles.platform, platform),
        sql`(lower(${avatarProfiles.username}) = ${name} OR lower(ltrim(${avatarProfiles.displayName}, '@')) = ${name})`,
        presentSince(idleMinutes, now),
        notHidden(avatarProfiles, now),
      ),
    )
    .orderBy(desc(avatarProfiles.lastSeenAt))
    .limit(1);
  return row ?? null;
}

export async function setHugsOptOut(db: Database, viewer: Viewer, optOut: boolean): Promise<void> {
  await db
    .update(avatarProfiles)
    .set({ hugsOptOut: optOut })
    .where(
      and(eq(avatarProfiles.platform, viewer.platform), eq(avatarProfiles.userId, viewer.userId)),
    );
}

/** Puts an outfit on, buying it first if needed. The profile row is locked, so it is paid once. */
export async function wearOutfit(
  db: Database,
  viewer: Viewer,
  outfit: string,
  price: number,
): Promise<'worn' | 'bought' | 'poor' | 'unknown-viewer'> {
  const result = await db.transaction(async (tx) => {
    const [profile] = await tx
      .select()
      .from(avatarProfiles)
      .where(
        and(eq(avatarProfiles.platform, viewer.platform), eq(avatarProfiles.userId, viewer.userId)),
      )
      .for('update');
    if (!profile) return 'unknown-viewer';
    const owned = outfit === 'default' || profile.ownedOutfits.includes(outfit);
    if (!owned) {
      const paid = await spendLoyaltyPoints(
        tx as unknown as Database,
        viewer.platform,
        viewer.userId,
        price,
        'outfit',
      );
      if (!paid) return 'poor';
    }
    await tx
      .update(avatarProfiles)
      .set({
        outfit,
        ownedOutfits: owned ? profile.ownedOutfits : [...profile.ownedOutfits, outfit],
      })
      .where(eq(avatarProfiles.id, profile.id));
    return owned ? 'worn' : 'bought';
  });
  forgetAvatar(viewer.platform, viewer);
  return result;
}
