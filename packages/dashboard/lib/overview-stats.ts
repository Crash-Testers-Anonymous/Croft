import { schema } from '@streamtool/db';
import { and, gte, inArray, lt } from 'drizzle-orm';
import { db } from '@/lib/db';
import { overlaysApi } from '@/lib/overlays';

const RELEVANT_TYPES = ['follow', 'subscribe', 'subscribe.gift', 'cheer', 'raid'] as const;

export interface DailyPoint {
  date: string;
  value: number;
}

export interface MetricStats {
  total: number;
  series: DailyPoint[];
}

export interface OverviewStats {
  followers: MetricStats;
  subscribers: MetricStats;
  bits: MetricStats;
  raids: MetricStats & { viewers: number };
  redemptions: MetricStats;
  tips: MetricStats & { unitLabel: string };
}

function bump(series: Map<string, number>, day: string, amount: number) {
  series.set(day, (series.get(day) ?? 0) + amount);
}

function toSeries(series: Map<string, number>): DailyPoint[] {
  return [...series.entries()]
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function sumOf(series: Map<string, number>): number {
  return [...series.values()].reduce((a, b) => a + b, 0);
}

/** Stats for the Overview page's stat cards + time-series chart, scoped to [monthStart,
 * monthEnd). Everything except `tips` comes straight off the `events`/`redemption_log` tables
 * dashboard already reads directly elsewhere; `tips` goes through the overlays service instead
 * since that's where the per-source $ conversion rates live (see tip-cup.ts's
 * aggregateFinancialEvents) — duplicating those rates here would just let the two drift. */
export async function getOverviewStats(monthStart: Date, monthEnd: Date): Promise<OverviewStats> {
  const [eventRows, redemptionRows, tips] = await Promise.all([
    db()
      .select({
        type: schema.events.type,
        data: schema.events.data,
        createdAt: schema.events.createdAt,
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
      .select({ redeemedAt: schema.redemptionLog.redeemedAt })
      .from(schema.redemptionLog)
      .where(
        and(
          gte(schema.redemptionLog.redeemedAt, monthStart),
          lt(schema.redemptionLog.redeemedAt, monthEnd),
        ),
      ),
    overlaysApi
      .get<{ total: number; unitLabel: string; byDay: { date: string; amount: number }[] }>(
        `/overlays/tip-cup/aggregate?from=${monthStart.toISOString()}&to=${monthEnd.toISOString()}`,
      )
      .catch(() => ({ total: 0, unitLabel: '$', byDay: [] })),
  ]);

  const followersSeries = new Map<string, number>();
  const subscribersSeries = new Map<string, number>();
  const bitsSeries = new Map<string, number>();
  const raidsSeries = new Map<string, number>();
  let raidViewers = 0;

  for (const row of eventRows) {
    const day = row.createdAt.toISOString().slice(0, 10);
    const data = (row.data as Record<string, unknown> | null) ?? {};
    switch (row.type) {
      case 'follow':
        bump(followersSeries, day, 1);
        break;
      case 'subscribe':
        bump(subscribersSeries, day, 1);
        break;
      case 'subscribe.gift':
        bump(subscribersSeries, day, Number(data.total ?? 1));
        break;
      case 'cheer':
        bump(bitsSeries, day, Number(data.bits ?? 0));
        break;
      case 'raid':
        bump(raidsSeries, day, 1);
        raidViewers += Number(data.viewers ?? 0);
        break;
      default:
        break;
    }
  }

  const redemptionsSeries = new Map<string, number>();
  for (const row of redemptionRows) {
    bump(redemptionsSeries, row.redeemedAt.toISOString().slice(0, 10), 1);
  }

  const tipsSeries = new Map<string, number>();
  for (const point of tips.byDay) tipsSeries.set(point.date, point.amount);

  return {
    followers: { total: sumOf(followersSeries), series: toSeries(followersSeries) },
    subscribers: { total: sumOf(subscribersSeries), series: toSeries(subscribersSeries) },
    bits: { total: sumOf(bitsSeries), series: toSeries(bitsSeries) },
    raids: { total: sumOf(raidsSeries), viewers: raidViewers, series: toSeries(raidsSeries) },
    redemptions: { total: redemptionRows.length, series: toSeries(redemptionsSeries) },
    tips: { total: tips.total, unitLabel: tips.unitLabel, series: toSeries(tipsSeries) },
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
