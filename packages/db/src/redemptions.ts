/** What happens to a rewards store redemption that waits for the streamer. */
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { loyaltyLedger, loyaltyPoints, redemptionLog, redemptionStoreItems } from './schema.js';

/** Marks a waiting redemption. A rejected one gives the points back, once. False when it was not
 * waiting any more. */
export async function settleRedemption(
  db: Database,
  id: number,
  status: 'fulfilled' | 'rejected',
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(redemptionLog)
      .set({ status })
      .where(and(eq(redemptionLog.id, id), eq(redemptionLog.status, 'pending')))
      .returning();
    if (!row) return false;
    if (status === 'fulfilled') return true;

    const [item] = await tx
      .select({ cost: redemptionStoreItems.cost })
      .from(redemptionStoreItems)
      .where(eq(redemptionStoreItems.id, row.itemId));
    const refund = row.cost ?? item?.cost ?? 0;
    if (refund > 0) {
      const { platform, userId } = row;
      await tx
        .update(loyaltyPoints)
        .set({ balance: sql`${loyaltyPoints.balance} + ${refund}`, updatedAt: new Date() })
        .where(and(eq(loyaltyPoints.platform, platform), eq(loyaltyPoints.userId, userId)));
      await tx
        .insert(loyaltyLedger)
        .values({ platform, userId, delta: refund, reason: 'redeem-refund' });
    }
    return true;
  });
}
