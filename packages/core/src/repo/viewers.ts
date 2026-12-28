/**
 * Active viewers / watch-time accrual (Phase 2 loyalty system). Split out of what used to be one
 * 924-line repo.ts — see this directory's own index.ts (repo.ts) for the split rationale.
 */
import { activeViewers, type Database, VIEWER_TIME_ZONE, watchTimeAccruals } from '@streamtool/db';
import { and, eq, inArray, lt, lte, not, or, sql } from 'drizzle-orm';

export const CHAT_PRESENCE_MS = 10 * 60_000;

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

/** `notSeenSince`: for a late viewer.leave, which must not remove somebody who came back. */
export async function removeActiveViewer(
  db: Database,
  platform: string,
  userId: string,
  notSeenSince?: Date,
) {
  await db
    .delete(activeViewers)
    .where(
      and(
        eq(activeViewers.platform, platform),
        eq(activeViewers.userId, userId),
        notSeenSince && lte(activeViewers.lastSeenAt, notSeenSince),
      ),
    );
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

/** Multi-row variant of touchActiveViewer — one UPDATE for the whole batch instead of one
 * round-trip per viewer touch (H3 in the engineering review — this is the "~2 Postgres writes
 * per chat message" the review measured, alongside insertChatMessage; see write-batcher.ts for
 * the buffering that feeds this). Still UPDATE-only, matching touchActiveViewer's own doc
 * comment above: a viewer with no active_viewers row (no prior viewer.join) simply matches zero
 * rows here, same as the singular version. Uses a VALUES-list join rather than looping N
 * individual UPDATEs, so this is one round-trip no matter how many distinct (platform, userId)
 * pairs are in `touches`. */
export async function touchActiveViewers(
  db: Database,
  touches: Array<{ platform: string; userId: string }>,
): Promise<void> {
  if (touches.length === 0) return;
  const values = sql.join(
    touches.map(({ platform, userId }) => sql`(${platform}, ${userId})`),
    sql`, `,
  );
  await db.execute(sql`
    UPDATE active_viewers AS av
    SET last_seen_at = ${sql.param(new Date(), activeViewers.lastSeenAt)}
    FROM (VALUES ${values}) AS touched(platform, user_id)
    WHERE av.platform = touched.platform AND av.user_id = touched.user_id
  `);
}

/** Evicts active_viewers rows that have gone quiet longer than staleMs — see touchActiveViewer's
 * doc comment for why this matters specifically for platforms with no viewer.leave event. */
export async function pruneStaleActiveViewers(db: Database, staleMs: number): Promise<number> {
  const cutoff = new Date(Date.now() - staleMs);
  // YouTube and Kick have no viewer list: a chatter counts for a while after their last message.
  const chatCutoff = new Date(Date.now() - CHAT_PRESENCE_MS);
  const chatOnly = inArray(activeViewers.platform, ['youtube', 'kick']);
  const result = await db
    .delete(activeViewers)
    .where(
      or(
        and(chatOnly, lt(activeViewers.lastSeenAt, chatCutoff)),
        and(not(chatOnly), lt(activeViewers.lastSeenAt, cutoff)),
      ),
    );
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
 *
 * Also writes one watchTimeAccruals summary row per platform with active viewers this tick (M6 —
 * see that table's own doc comment in schema.ts for why a summary row per platform, not per
 * viewer). A second, cheap round-trip (GROUP BY over active_viewers, a small table) rather than
 * trying to extract per-platform award totals back out of the bulk UPSERT's RETURNING — Postgres
 * doesn't expose the ON CONFLICT UPDATE's `excluded` values in RETURNING, only the row's final
 * state, so recomputing from the same viewer counts driving the UPSERT is simpler than a second
 * derived query against post-update balances.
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
  //
  // Explicit ::bigint casts on every branch (including the ELSE): without them, Postgres can't
  // infer a type for an all-parameterized CASE expression and defaults it to `text`, which then
  // fails to assign into loyalty_points.balance (bigint) with "column is of type bigint but
  // expression is of type text" — a real bug this function shipped with, caught only once a real
  // Postgres integration test exercised the per-platform-rate branch (the previous scheduler.ts
  // unit test only ever mocked this function, and this code path is only reached when an install
  // has actually configured a per-platform rate — see repo/settings.ts's getWatchTimeRates).
  const platformCases = Object.entries(ratesPerPlatform).map(
    ([platform, rate]) => sql`WHEN ${platform} THEN ${rate}::bigint`,
  );
  const rateExpr =
    platformCases.length > 0
      ? sql`CASE platform ${sql.join(platformCases, sql` `)} ELSE ${defaultRate}::bigint END`
      : sql`${defaultRate}::bigint`;

  const countsByPlatform = await db
    .select({ platform: activeViewers.platform, viewerCount: sql<number>`count(*)::int` })
    .from(activeViewers)
    .groupBy(activeViewers.platform);

  const result = await db.execute(sql`
    INSERT INTO loyalty_points (platform, user_id, username, balance, updated_at)
    SELECT platform, user_id, username, ${rateExpr}, now()
    FROM active_viewers
    ON CONFLICT (platform, user_id) DO UPDATE
    SET balance = loyalty_points.balance + excluded.balance,
        username = excluded.username,
        updated_at = now()
  `);

  // One tick is one watched minute: lifetime (ranks) and per Pacific month (viewer of the month).
  await db.execute(sql`
    INSERT INTO viewer_watch_time (platform, user_id, minutes)
    SELECT platform, user_id, 1 FROM active_viewers
    ON CONFLICT (platform, user_id) DO UPDATE
    SET minutes = viewer_watch_time.minutes + 1
  `);
  await db.execute(sql`
    INSERT INTO viewer_month_stats (month, platform, user_id, username, minutes, points)
    SELECT to_char(now() AT TIME ZONE ${VIEWER_TIME_ZONE}, 'YYYY-MM'),
           platform, user_id, username, 1, ${rateExpr}
    FROM active_viewers
    ON CONFLICT (month, platform, user_id) DO UPDATE
    SET minutes = viewer_month_stats.minutes + 1,
        points = viewer_month_stats.points + excluded.points,
        username = excluded.username
  `);

  const accrualRows = countsByPlatform
    .filter((row) => row.viewerCount > 0)
    .map((row) => {
      const ratePerViewer = ratesPerPlatform[row.platform] ?? defaultRate;
      return {
        platform: row.platform,
        viewerCount: row.viewerCount,
        ratePerViewer,
        totalAwarded: row.viewerCount * ratePerViewer,
      };
    });
  if (accrualRows.length > 0) {
    await db.insert(watchTimeAccruals).values(accrualRows);
  }

  return result.rowCount ?? 0;
}
