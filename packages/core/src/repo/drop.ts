/**
 * Drop game: entry, cooldown, prize and "today's best" in one transaction per throw, serialised
 * per viewer so two messages in the same moment cannot both get through the cooldown.
 */
import { type Database, dropThrows, notHidden } from '@streamtool/db';
import type { DropSettings } from '@streamtool/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import { dayIn } from '../games/drop-physics.js';
import { adjustLoyaltyBalance, spendLoyaltyPoints } from './loyalty.js';
import type { Viewer } from './screen.js';

export type DropKind = 'parachute' | 'plinko';

export type DropResult =
  | { status: 'cooldown' | 'poor' }
  | { status: 'ok'; id: number; score: number; best: boolean };

export async function bestToday(db: Database, day: string) {
  const [row] = await db
    .select({
      name: sql<string>`coalesce(nullif(${dropThrows.displayName}, ''), ${dropThrows.username})`,
      score: dropThrows.score,
      kind: dropThrows.kind,
    })
    .from(dropThrows)
    .where(and(eq(dropThrows.day, day), notHidden(dropThrows)))
    .orderBy(desc(dropThrows.score), dropThrows.id)
    .limit(1);
  return row ?? null;
}

export async function playDrop(
  db: Database,
  viewer: Viewer,
  kind: DropKind,
  settings: DropSettings,
  seed: number,
  scoreFor: () => number,
  now = new Date(),
): Promise<DropResult> {
  return db.transaction(async (tx) => {
    const t = tx as unknown as Database;
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`drop:${viewer.platform}:${viewer.userId}`}))`,
    );
    const [last] = await tx
      .select({ createdAt: dropThrows.createdAt })
      .from(dropThrows)
      .where(and(eq(dropThrows.platform, viewer.platform), eq(dropThrows.userId, viewer.userId)))
      .orderBy(desc(dropThrows.createdAt))
      .limit(1);
    if (last && now.getTime() - last.createdAt.getTime() < settings.cooldownSeconds * 1000) {
      return { status: 'cooldown' };
    }
    const { platform, userId, username } = viewer;
    if (!(await spendLoyaltyPoints(t, platform, userId, settings.entryCost, 'drop-entry'))) {
      return { status: 'poor' };
    }
    const score = scoreFor();
    const day = dayIn(settings.timezone, now);
    const previous = await bestToday(t, day);
    const [row] = await tx
      .insert(dropThrows)
      .values({
        kind,
        platform,
        userId,
        username,
        displayName: viewer.displayName ?? '',
        seed,
        score,
        day,
        createdAt: now,
      })
      .returning({ id: dropThrows.id });
    if (score > 0) await adjustLoyaltyBalance(t, platform, userId, username, score, 'drop-prize');
    return {
      status: 'ok',
      id: row.id,
      score,
      best: score > 0 && score > (previous?.score ?? 0),
    };
  });
}

/** For a drop that could not be shown: the entry goes back and the prize comes off, once. */
export async function voidDrop(
  db: Database,
  viewer: Viewer,
  id: number,
  entryCost: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    const t = tx as unknown as Database;
    const [row] = await tx.delete(dropThrows).where(eq(dropThrows.id, id)).returning();
    if (!row) return;
    const { platform, userId, username } = viewer;
    if (entryCost > 0) {
      await adjustLoyaltyBalance(t, platform, userId, username, entryCost, 'drop-refund');
    }
    if (row.score > 0) {
      await adjustLoyaltyBalance(t, platform, userId, username, -row.score, 'drop-void');
    }
  });
}
