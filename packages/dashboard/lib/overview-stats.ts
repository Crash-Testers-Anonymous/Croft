import { schema } from '@streamtool/db';
import { and, gte, inArray, lt } from 'drizzle-orm';
import { db } from '@/lib/db';
import { overlaysApi } from '@/lib/overlays';

const RELEVANT_TYPES = ['follow', 'subscribe', 'subscribe.gift', 'cheer', 'raid'] as const;

export interface OverviewStats {
  followers: number;
  subscribers: number; // Twitch
  members: number; // YouTube
  bits: number;
  raids: number;
  raidViewers: number;
  redemptions: number;
  tips: { total: number; unitLabel: string }; // donations + Super Chats
  tiktokGifts: { total: number; unitLabel: string };
}

async function aggregate(
  monthStart: Date,
  monthEnd: Date,
  filter: { types?: string[]; platforms?: string[] },
): Promise<{ total: number; unitLabel: string }> {
  const params = new URLSearchParams({
    from: monthStart.toISOString(),
    to: monthEnd.toISOString(),
  });
  if (filter.types?.length) params.set('types', filter.types.join(','));
  if (filter.platforms?.length) params.set('platforms', filter.platforms.join(','));
  return overlaysApi
    .get<{ total: number; unitLabel: string }>(`/overlays/tip-cup/aggregate?${params}`)
    .catch(() => ({ total: 0, unitLabel: '$' }));
}

/** Stats for the Overview page's stat cards, scoped to [monthStart, monthEnd). Everything except
 * `tips`/`tiktokGifts` comes straight off the `events`/`redemption_log` tables the dashboard
 * already reads directly elsewhere; those two go through the overlays service instead since
 * that's where the per-source $ conversion rates live (see tip-cup.ts's
 * aggregateFinancialEvents) — duplicating those rates here would just let the two drift. They're
 * kept as separate calls (rather than one blended "Tips" number) so a TikTok gift-diamond total
 * doesn't get silently folded into a Twitch/YouTube cash-donation total. */
export async function getOverviewStats(monthStart: Date, monthEnd: Date): Promise<OverviewStats> {
  const [eventRows, redemptionRows, tips, tiktokGifts] = await Promise.all([
    db()
      .select({
        type: schema.events.type,
        platform: schema.events.platform,
        data: schema.events.data,
      })
      .from(schema.events)
      .where(
        and(
          inArray(schema.events.type, [...RELEVANT_TYPES]),
          gte(schema.events.createdAt, monthStart),
          lt(schema.events.createdAt, monthEnd),
        ),
      ),
    db()
      .select({ id: schema.redemptionLog.id })
      .from(schema.redemptionLog)
      .where(
        and(
          gte(schema.redemptionLog.redeemedAt, monthStart),
          lt(schema.redemptionLog.redeemedAt, monthEnd),
        ),
      ),
    aggregate(monthStart, monthEnd, { types: ['donation', 'superchat'] }),
    aggregate(monthStart, monthEnd, { types: ['gift'], platforms: ['tiktok'] }),
  ]);

  let followers = 0;
  let subscribers = 0;
  let members = 0;
  let bits = 0;
  let raids = 0;
  let raidViewers = 0;

  for (const row of eventRows) {
    const data = (row.data as Record<string, unknown> | null) ?? {};
    switch (row.type) {
      case 'follow':
        followers += 1;
        break;
      case 'subscribe':
        if (row.platform === 'twitch') subscribers += 1;
        else if (row.platform === 'youtube') members += 1;
        break;
      case 'subscribe.gift':
        if (row.platform === 'twitch') subscribers += Number(data.total ?? 1);
        else if (row.platform === 'youtube') members += 1; // one event per gifted membership
        break;
      case 'cheer':
        bits += Number(data.bits ?? 0);
        break;
      case 'raid':
        raids += 1;
        raidViewers += Number(data.viewers ?? 0);
        break;
      default:
        break;
    }
  }

  return {
    followers,
    subscribers,
    members,
    bits,
    raids,
    raidViewers,
    redemptions: redemptionRows.length,
    tips,
    tiktokGifts,
  };
}

/** yyyy-mm → [monthStart, monthEnd) in UTC. Falls back to the current UTC month for a missing or
 * malformed `month` search param. */
export function parseMonthParam(month: string | undefined): {
  start: Date;
  end: Date;
  key: string;
} {
  const now = new Date();
  const match = month?.match(/^(\d{4})-(\d{2})$/);
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const monthIndex = match ? Number(match[2]) - 1 : now.getUTCMonth();
  const start = new Date(Date.UTC(year, monthIndex, 1));
  const end = new Date(Date.UTC(year, monthIndex + 1, 1));
  return {
    start,
    end,
    key: `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}`,
  };
}
