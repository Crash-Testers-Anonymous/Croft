/** Stream avatars: who is on screen, what they wear, and whether they accept hugs. */
import { avatarProfiles, type Database, screenBlocks } from '@streamtool/db';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { spendLoyaltyPoints } from './loyalty.js';
import type { Viewer } from './screen.js';

export type AvatarProfile = typeof avatarProfiles.$inferSelect;

const presentSince = (idleMinutes: number, now: Date) =>
  gt(avatarProfiles.lastSeenAt, new Date(now.getTime() - idleMinutes * 60_000));

const notBlocked = (now: Date) => sql`NOT EXISTS (
  SELECT 1 FROM ${screenBlocks}
  WHERE ${screenBlocks.platform} = ${avatarProfiles.platform}
    AND ${screenBlocks.viewer} IN (${avatarProfiles.userId}, lower(${avatarProfiles.username}))
    AND (${screenBlocks.until} IS NULL OR ${screenBlocks.until} > ${now.toISOString()})
)`;

/** Records that a viewer just chatted and returns their character. */
export async function seeAvatar(
  db: Database,
  viewer: Viewer,
  displayName: string,
  now = new Date(),
): Promise<AvatarProfile> {
  const seen = { username: viewer.username, displayName, lastSeenAt: now };
  const [row] = await db
    .insert(avatarProfiles)
    .values({ platform: viewer.platform, userId: viewer.userId, ...seen })
    .onConflictDoUpdate({
      target: [avatarProfiles.platform, avatarProfiles.userId],
      set: seen,
    })
    .returning();
  return row;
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
    .where(and(presentSince(idleMinutes, now), notBlocked(now)))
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
  const name = username.toLowerCase();
  const [row] = await db
    .select()
    .from(avatarProfiles)
    .where(
      and(
        eq(avatarProfiles.platform, platform),
        sql`(lower(${avatarProfiles.username}) = ${name} OR lower(${avatarProfiles.displayName}) = ${name})`,
        presentSince(idleMinutes, now),
        notBlocked(now),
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
  return db.transaction(async (tx) => {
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
}
