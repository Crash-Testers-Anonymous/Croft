/**
 * Shared by core, overlays and the dashboard for the viewer features: daily check-in, lurk, ranks,
 * viewer of the month and walk-ons. Settings live in feature_settings, row 'viewers' (not secret: overlay
 * pages show parts of them).
 */
import { eq, lt, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { automodRules, featureSettings, viewerLurkers, viewerMonthStats } from './schema.js';

/** The month and every "which day is it" decision for viewers is made in this zone. */
export const VIEWER_TIME_ZONE = 'America/Los_Angeles';

export type RankBasis = 'points' | 'hours';

export interface Rank {
  name: string;
  at: number;
}

export interface Milestone {
  streak: number;
  bonus: number;
}

export interface ViewerSettings {
  /** Never shown on screen and left out of the podium (bots, blocked viewers). Lower case. */
  hiddenUsers: string[];
  /** Title of the channel point reward that checks a viewer in; '' = command only. */
  rewardTitle: string;
  /** Lines of "streams:bonus points". */
  milestones: string[];
  rankBasis: RankBasis;
  /** Lines of "name:threshold", threshold in points or watched hours. */
  ranks: string[];
}

export const DEFAULT_VIEWER_SETTINGS: ViewerSettings = {
  hiddenUsers: [],
  rewardTitle: '',
  milestones: ['5:100', '10:250', '25:1000'],
  rankBasis: 'points',
  ranks: ['Newcomer:0', 'Regular:500', 'Veteran:2500', 'Legend:10000'],
};

const MAX_LINES = 50;
export const MAX_RANK_NAME = 40;

export class InvalidViewerSettingError extends Error {}

function splitLine(line: string, what: string): [string, number] {
  const cut = line.lastIndexOf(':');
  const left = line.slice(0, cut).trim();
  const right = Number(line.slice(cut + 1).trim());
  if (cut < 1 || !left || !Number.isInteger(right) || right < 0 || right > 1_000_000_000) {
    throw new InvalidViewerSettingError(`"${line}" is not a valid ${what}`);
  }
  return [left, right];
}

export function parseMilestones(lines: string[]): Milestone[] {
  return lines
    .map((line) => {
      const [left, bonus] = splitLine(line, 'milestone (streams:points)');
      const streak = Number(left);
      if (!Number.isInteger(streak) || streak < 1) {
        throw new InvalidViewerSettingError(`"${line}" needs a whole number of streams`);
      }
      return { streak, bonus };
    })
    .sort((a, b) => a.streak - b.streak);
}

export function parseRanks(lines: string[]): Rank[] {
  return lines
    .map((line) => {
      const [name, at] = splitLine(line, 'rank (name:threshold)');
      if (name.length > MAX_RANK_NAME) {
        throw new InvalidViewerSettingError(`rank names are at most ${MAX_RANK_NAME} characters`);
      }
      return { name, at };
    })
    .sort((a, b) => a.at - b.at);
}

/** The highest rank reached and the one after it; either may be null. */
export function rankFor(ranks: Rank[], value: number): { rank: Rank | null; next: Rank | null } {
  let rank: Rank | null = null;
  for (const r of ranks) {
    if (value < r.at) return { rank, next: r };
    rank = r;
  }
  return { rank, next: null };
}

/** Throws InvalidViewerSettingError; returns the normalised settings. */
export function checkViewerSettings(input: ViewerSettings): ViewerSettings {
  const clean = (lines: string[]) => lines.map((l) => l.trim()).filter(Boolean);
  const out: ViewerSettings = {
    hiddenUsers: clean(input.hiddenUsers)
      .map((u) => u.replace(/^@/, '').toLowerCase())
      .slice(0, 500),
    rewardTitle: input.rewardTitle.trim().slice(0, 100),
    milestones: clean(input.milestones),
    rankBasis: input.rankBasis === 'hours' ? 'hours' : 'points',
    ranks: clean(input.ranks),
  };
  if (out.milestones.length > MAX_LINES || out.ranks.length > MAX_LINES) {
    throw new InvalidViewerSettingError(`at most ${MAX_LINES} lines`);
  }
  parseMilestones(out.milestones);
  parseRanks(out.ranks);
  return out;
}

const FEATURE = 'viewers';

export async function getViewerSettings(db: Database): Promise<ViewerSettings> {
  const [row] = await db.select().from(featureSettings).where(eq(featureSettings.feature, FEATURE));
  return { ...DEFAULT_VIEWER_SETTINGS, ...(row?.settings as Partial<ViewerSettings> | undefined) };
}

export async function saveViewerSettings(
  db: Database,
  patch: Partial<ViewerSettings>,
): Promise<ViewerSettings> {
  const settings = checkViewerSettings({ ...(await getViewerSettings(db)), ...patch });
  await db
    .insert(featureSettings)
    .values({ feature: FEATURE, settings: { ...settings } })
    .onConflictDoUpdate({
      target: featureSettings.feature,
      set: { settings: { ...settings }, updatedAt: new Date() },
    });
  return settings;
}

/** Enabled automod word rules, lower case: a name or text containing one is not put on screen. */
export async function getBlockedWords(db: Database): Promise<string[]> {
  const rows = await db.select().from(automodRules).where(eq(automodRules.enabled, true));
  return rows
    .filter((r) => r.ruleType === 'word' && r.pattern)
    .map((r) => String(r.pattern).toLowerCase());
}

export function isHiddenViewer(
  settings: Pick<ViewerSettings, 'hiddenUsers'>,
  blockedWords: string[],
  ...names: Array<string | undefined>
): boolean {
  return names.some((name) => {
    const lower = (name ?? '').toLowerCase();
    return (
      lower !== '' &&
      (settings.hiddenUsers.includes(lower) || blockedWords.some((w) => lower.includes(w)))
    );
  });
}

/** 'YYYY-MM' in VIEWER_TIME_ZONE. */
export function viewerMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: VIEWER_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}`;
}

export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * Deletes what no page or overlay reads any more: month figures before the previous month, and lurks
 * of an earlier stream. Check-ins and watch time stay: one row per viewer, which streaks and ranks
 * need for as long as the viewer may come back.
 */
export async function pruneViewerFeatures(
  db: Database,
  lurkMaxMs: number,
  now = new Date(),
): Promise<{ months: number; lurkers: number }> {
  const months = await db
    .delete(viewerMonthStats)
    .where(lt(viewerMonthStats.month, previousMonth(viewerMonth(now))));
  const lurkers = await db
    .delete(viewerLurkers)
    .where(lt(viewerLurkers.since, new Date(now.getTime() - lurkMaxMs)));
  return { months: months.rowCount ?? 0, lurkers: lurkers.rowCount ?? 0 };
}

/** Ledger reasons that are not "earning": spending, refunds, transfers and gambling. A negative
 * row never counts against anyone, whatever step charged it. */
const NOT_EARNED = sql`('redeem', 'songrequest', 'gift-sent', 'gift-received', 'raffle-entry', 'raffle-refund', 'roulette', 'effect', 'effect-refund', 'effect-instead')`;

export interface ViewerStanding {
  /** Points earned: the balance with spending and gifts undone, so spending never demotes. */
  points: number;
  minutes: number;
}

export async function getViewerStanding(
  db: Database,
  platform: string,
  userId: string,
): Promise<ViewerStanding> {
  const result = await db.execute(sql`
    SELECT
      COALESCE((SELECT balance FROM loyalty_points
                WHERE platform = ${platform} AND user_id = ${userId}), 0)
      - COALESCE((SELECT sum(delta) FROM loyalty_ledger
                  WHERE platform = ${platform} AND user_id = ${userId}
                    AND (delta < 0 OR reason IN ${NOT_EARNED})), 0) AS points,
      COALESCE((SELECT minutes FROM viewer_watch_time
                WHERE platform = ${platform} AND user_id = ${userId}), 0) AS minutes
  `);
  const row = result.rows[0] as { points: unknown; minutes: unknown } | undefined;
  return { points: Math.max(0, Number(row?.points ?? 0)), minutes: Number(row?.minutes ?? 0) };
}

export interface MonthEntry {
  platform: string;
  userId: string;
  /** The display name. */
  username: string;
  points: number;
  minutes: number;
}

/** The month's best viewers, hidden viewers and nobody with nothing left out. */
export async function getMonthLeaders(
  db: Database,
  month: string,
  basis: RankBasis,
  limit = 3,
): Promise<MonthEntry[]> {
  const start = sql`((${`${month}-01`}::timestamp) AT TIME ZONE ${VIEWER_TIME_ZONE})`;
  const end = sql`((${`${month}-01`}::timestamp + interval '1 month') AT TIME ZONE ${VIEWER_TIME_ZONE})`;
  const order = basis === 'hours' ? sql`minutes` : sql`points`;
  const result = await db.execute(sql`
    WITH watched AS (
      SELECT platform, user_id, username, minutes, points
      FROM viewer_month_stats WHERE month = ${month}
    ), earned AS (
      SELECT platform, user_id, sum(delta) AS points
      FROM loyalty_ledger
      WHERE created_at >= ${start} AND created_at < ${end} AND delta > 0 AND reason NOT IN ${NOT_EARNED}
      GROUP BY platform, user_id
    )
    SELECT * FROM (
      SELECT platform, user_id,
             COALESCE(watched.username, lp.username) AS username,
             -- YouTube's username is the channel id, which is never shown.
             COALESCE(vn.display_name,
                      NULLIF(COALESCE(watched.username, lp.username), user_id)) AS display_name,
             COALESCE(watched.points, 0) + COALESCE(earned.points, 0) AS points,
             COALESCE(watched.minutes, 0) AS minutes
      FROM watched
      FULL OUTER JOIN earned USING (platform, user_id)
      LEFT JOIN loyalty_points lp USING (platform, user_id)
      LEFT JOIN seen_viewers vn USING (platform, user_id)
    ) totals
    WHERE ${order} > 0 AND display_name IS NOT NULL
    ORDER BY ${order} DESC, display_name
    LIMIT ${limit + 500}
  `);
  const settings = await getViewerSettings(db);
  const blocked = await getBlockedWords(db);
  return (result.rows as Array<Record<string, unknown>>)
    .map((r) => ({
      platform: String(r.platform),
      userId: String(r.user_id),
      username: String(r.display_name),
      login: String(r.username ?? ''),
      points: Number(r.points),
      minutes: Number(r.minutes),
    }))
    .filter((e) => !isHiddenViewer(settings, blocked, e.username, e.login))
    .slice(0, limit)
    .map(({ login: _login, ...entry }) => entry);
}
