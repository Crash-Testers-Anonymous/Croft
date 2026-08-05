/**
 * Active viewers / watch-time accrual (Phase 2 loyalty system). Split out of what used to be one
 * 924-line repo.ts — see this directory's own index.ts (repo.ts) for the split rationale.
 */
import { activeViewers, type Database } from '@streamtool/db';
import { and, eq, lt, sql } from 'drizzle-orm';

export async function upsertActiveViewer(
  db: Database,
  platform: string,
  userId: string,
  username: string,
) {
  await db
    .insert(activeViewers)
    .values({ platform, userId, username, joinedAt: new Date(), lastSeenAt: new Date() })
    .onConflictDoUpdate({
      target: [activeViewers.platform, activeViewers.userId],
      set: { lastSeenAt: new Date(), username },
    });
}

export async function removeActiveViewer(db: Database, platform: string, userId: string) {
  await db
    .delete(activeViewers)
    .where(and(eq(activeViewers.platform, platform), eq(activeViewers.userId, userId)));
}

/**
 * Refreshes lastSeenAt for an already-known active viewer — deliberately UPDATE-only (no upsert)
 * so an event from someone we never saw a viewer.join for doesn't fabricate a presence row.
 * Exists because TikTok's WebCast protocol never emits viewer.leave (see
 * packages/tiktok/src/live-connector-adapter.ts) — a TikTok viewer who joins and later actually
 * leaves would otherwise sit in active_viewers earning watch-time points forever. Any other
 * presence signal from that viewer (chat, like, share, a paid event, ...) keeps their row fresh;
 * pruneStaleActiveViewers below removes anyone who's gone quiet.
 */
export async function touchActiveViewer(db: Database, platform: string, userId: string) {
  await db
    .update(activeViewers)
    .set({ lastSeenAt: new Date() })
    .where(and(eq(activeViewers.platform, platform), eq(activeViewers.userId, userId)));
}

/** Evicts active_viewers rows that have gone quiet longer than staleMs — see touchActiveViewer's
 * doc comment for why this matters specifically for platforms with no viewer.leave event. */
export async function pruneStaleActiveViewers(db: Database, staleMs: number): Promise<number> {
  const cutoff = new Date(Date.now() - staleMs);
  const result = await db.delete(activeViewers).where(lt(activeViewers.lastSeenAt, cutoff));
  return result.rowCount ?? 0;
}

export async function listActiveViewers(db: Database) {
  return db.select().from(activeViewers);
}

/**
 * Awards a per-platform points-per-tick rate to every currently active viewer in one statement
 * instead of one round-trip per viewer — the watch-time loop previously did a sequential
 * `adjustLoyaltyBalance` per row, which at 10k concurrent viewers is 10k one-at-a-time
 * round-trips every 60s. `ratesPerPlatform` maps platform -> rate (see repo/settings.ts's
 * getWatchTimeRates); any platform not present in the map uses `defaultRate`. Still a single
 * bulk INSERT...SELECT — the per-platform CASE lives inside the SELECT list rather than looping
 * one query per platform, so this stays one round-trip no matter how many platforms are
 * configured.
 */
export async function accrueWatchTimePoints(
  db: Database,
  ratesPerPlatform: Record<string, number>,
  defaultRate: number,
): Promise<number> {
  // Literal table/column identifiers here are our own schema (static, not user input) — the rate
  // values are the only interpolated runtime values, and each one goes through drizzle's `sql`
  // template as its own parameter (not string-concatenated), same as the old single pointsPerTick
  // value was. Build the CASE WHEN list dynamically from whatever platforms actually have a
  // configured rate — everything else falls through to defaultRate in the final ELSE.
  const platformCases = Object.entries(ratesPerPlatform).map(
    ([platform, rate]) => sql`WHEN ${platform} THEN ${rate}`,
  );
  const rateExpr =
    platformCases.length > 0
      ? sql`CASE platform ${sql.join(platformCases, sql` `)} ELSE ${defaultRate} END`
      : sql`${defaultRate}`;
  const result = await db.execute(sql`
    INSERT INTO loyalty_points (platform, user_id, username, balance, updated_at)
    SELECT platform, user_id, username, ${rateExpr}, now()
    FROM active_viewers
    ON CONFLICT (platform, user_id) DO UPDATE
    SET balance = loyalty_points.balance + excluded.balance,
        username = excluded.username,
        updated_at = now()
  `);
  return result.rowCount ?? 0;
}
