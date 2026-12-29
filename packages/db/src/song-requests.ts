/** The end of a song request: it played, or it was given up on and its points go back. */
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { loyaltyLedger, loyaltyPoints, songRequests } from './schema.js';

/** Ends one waiting request, or without an id all of them. Returns those whose points were given
 * back, once: a request that has ended is left alone. */
export async function endSongRequests(
  db: Database,
  status: 'played' | 'rejected',
  id?: number,
): Promise<(typeof songRequests.$inferSelect)[]> {
  return db.transaction(async (tx) => {
    const ended = await tx
      .update(songRequests)
      .set({ status })
      .where(
        and(
          eq(songRequests.status, 'queued'),
          id === undefined ? undefined : eq(songRequests.id, id),
        ),
      )
      .returning();
    if (status === 'played') return [];
    const refunds = ended.filter((request) => request.cost > 0);
    for (const { platform, userId, cost } of refunds) {
      await tx
        .update(loyaltyPoints)
        .set({ balance: sql`${loyaltyPoints.balance} + ${cost}`, updatedAt: new Date() })
        .where(and(eq(loyaltyPoints.platform, platform), eq(loyaltyPoints.userId, userId)));
      await tx
        .insert(loyaltyLedger)
        .values({ platform, userId, delta: cost, reason: 'songrequest-refund' });
    }
    return refunds;
  });
}
