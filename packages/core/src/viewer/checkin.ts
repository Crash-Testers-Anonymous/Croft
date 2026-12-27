import { type Database, type Milestone, viewerCheckins } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';
import { adjustLoyaltyBalance } from '../repo/loyalty.js';
import { getBroadcastPair } from './broadcasts.js';

export type CheckinResult =
  | { status: 'offline' }
  | { status: 'already'; streak: number; total: number }
  | { status: 'checked-in'; streak: number; best: number; total: number; bonus: number };

/**
 * One check-in per viewer per broadcast. The row lock makes a double redeem count once, and the
 * milestone bonus commits together with the streak (ledger reason 'checkin').
 */
export async function checkIn(
  db: Database,
  platform: string,
  userId: string,
  username: string,
  milestones: Milestone[],
  now = new Date(),
  displayName = username,
): Promise<CheckinResult> {
  const { current, previous } = await getBroadcastPair(db, now, platform);
  if (!current) return { status: 'offline' };
  return db.transaction(async (tx) => {
    const who = and(eq(viewerCheckins.platform, platform), eq(viewerCheckins.userId, userId));
    await tx
      .insert(viewerCheckins)
      .values({ platform, userId, username: displayName })
      .onConflictDoNothing();
    const [row] = await tx.select().from(viewerCheckins).where(who).for('update');
    const last = row.lastCheckinAt;
    if (last && last >= current.start) {
      return { status: 'already', streak: row.streak, total: row.total };
    }
    const streak = last && previous && last >= previous.start ? row.streak + 1 : 1;
    const best = Math.max(row.bestStreak, streak);
    const total = row.total + 1;
    await tx
      .update(viewerCheckins)
      .set({ username: displayName, streak, bestStreak: best, total, lastCheckinAt: now })
      .where(who);
    const bonus = milestones.find((m) => m.streak === streak)?.bonus ?? 0;
    if (bonus > 0) {
      await adjustLoyaltyBalance(
        tx as unknown as Database,
        platform,
        userId,
        username,
        bonus,
        'checkin',
      );
    }
    return { status: 'checked-in', streak, best, total, bonus };
  });
}
