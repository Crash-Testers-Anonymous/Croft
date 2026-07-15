/**
 * Tip-cup / support-meter aggregation. No single upstream event carries a
 * combined "how much has this stream made so far" total, so this keeps a
 * running counter (in `tip_cup_totals`, keyed by the current reset-period)
 * and normalizes every financial StreamEvent to one unit via configurable
 * per-source conversion rates (in `tip_cup_config`).
 */
import { type Database, events, tipCupConfig, tipCupTotals } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';

export type ResetPeriod = 'session' | 'daily' | 'monthly' | 'all-time';

export interface TipCupConfig {
  resetPeriod: ResetPeriod;
  timezone: string;
  goalUnits: number;
  unitLabel: string;
  conversionRates: Record<string, number>;
}

/** Event types extractUnits() can ever produce a non-null result for — lets callers skip
 * touching config/DB entirely for the chat.message-per-second hot path. */
export const FINANCIAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'cheer',
  'subscribe',
  'subscribe.gift',
  'superchat',
  'gift',
  'donation',
]);

// Sane defaults, overridable per-streamer via PATCH /overlays/tip-cup/config.
// Values are "how many of this unit equal 1 configured unit (unitLabel)".
const DEFAULT_RATES: Record<string, number> = {
  'twitch.cheer.bit': 0.01, // 100 bits = $1
  'twitch.subscribe.tier.1000': 4.99,
  'twitch.subscribe.tier.2000': 9.99,
  'twitch.subscribe.tier.3000': 24.99,
  'youtube.subscribe': 4.99, // flat estimate per new/upgraded membership
  'youtube.gift.membership': 4.99, // per gifted membership
  'tiktok.gift.diamond': 0.005,
  'donation.default': 1, // assumed already denominated in the configured unit (unitLabel)
  // approximate, streamer-overridable — converts a currency-tagged donation/superchat amount
  // into the configured unit; USD 1.0 is the implicit baseline if unitLabel is a $ amount
  'donation.currency.USD': 1,
  'donation.currency.EUR': 0.92,
  'donation.currency.GBP': 0.79,
  'donation.currency.JPY': 149,
  'donation.currency.CAD': 1.36,
  'donation.currency.AUD': 1.51,
};

const CONFIG_ROW_ID = 1;

function toConfig(row: typeof tipCupConfig.$inferSelect): TipCupConfig {
  return {
    resetPeriod: row.resetPeriod as ResetPeriod,
    timezone: row.timezone,
    goalUnits: row.goalUnits,
    unitLabel: row.unitLabel,
    conversionRates: { ...DEFAULT_RATES, ...row.conversionRates },
  };
}

// In-memory cache so the hot event path (one Postgres round trip per financial event) doesn't
// hit the DB — invalidated on every updateTipCupConfig() call, refetched lazily after that.
let cached: TipCupConfig | null = null;

export async function getTipCupConfig(db: Database): Promise<TipCupConfig> {
  if (cached) return cached;

  const [row] = await db.select().from(tipCupConfig).where(eq(tipCupConfig.id, CONFIG_ROW_ID));
  if (row) {
    cached = toConfig(row);
    return cached;
  }

  // race-safe: two concurrent first-events both take this path, onConflictDoNothing lets the
  // loser's insert become a no-op instead of a unique-violation, then both re-select the winner's row
  await db
    .insert(tipCupConfig)
    .values({ id: CONFIG_ROW_ID })
    .onConflictDoNothing({ target: tipCupConfig.id });
  const [created] = await db.select().from(tipCupConfig).where(eq(tipCupConfig.id, CONFIG_ROW_ID));
  cached = toConfig(created);
  return cached;
}

export async function updateTipCupConfig(
  db: Database,
  patch: Partial<TipCupConfig>,
): Promise<TipCupConfig> {
  await getTipCupConfig(db); // ensure the row exists
  await db
    .update(tipCupConfig)
    .set({
      ...(patch.resetPeriod ? { resetPeriod: patch.resetPeriod } : {}),
      ...(patch.timezone ? { timezone: patch.timezone } : {}),
      ...(patch.goalUnits !== undefined ? { goalUnits: patch.goalUnits } : {}),
      ...(patch.unitLabel ? { unitLabel: patch.unitLabel } : {}),
      ...(patch.conversionRates ? { conversionRates: patch.conversionRates } : {}),
      updatedAt: new Date(),
    })
    .where(eq(tipCupConfig.id, CONFIG_ROW_ID));
  cached = null;
  return getTipCupConfig(db);
}

let sessionStartedAt = new Date();

/** Called once at process start — "session" resets whenever the overlays service restarts. */
export function markSessionStart(): void {
  sessionStartedAt = new Date();
}

/** yyyy-mm-dd / yyyy-mm in the given IANA zone, not UTC — a streamer well west of UTC
 * would otherwise see their "daily" goal reset mid-afternoon local time. */
function localDateParts(
  date: Date,
  timezone: string,
): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return { year: get('year'), month: get('month'), day: get('day') };
}

export function currentPeriodKey(
  resetPeriod: ResetPeriod,
  timezone = 'UTC',
  now = new Date(),
): string {
  switch (resetPeriod) {
    case 'session':
      return `session:${sessionStartedAt.toISOString()}`;
    case 'daily': {
      const { year, month, day } = localDateParts(now, timezone);
      return `daily:${year}-${month}-${day}`;
    }
    case 'monthly': {
      const { year, month } = localDateParts(now, timezone);
      return `monthly:${year}-${month}`;
    }
    case 'all-time':
      return 'all-time';
  }
}

function currencyRate(rates: Record<string, number>, currency: unknown): number {
  if (typeof currency !== 'string') return rates['donation.default'] ?? 1;
  return rates[`donation.currency.${currency.toUpperCase()}`] ?? rates['donation.default'] ?? 1;
}

/** Returns the number of configured units this event contributes, or null if it's not financial.
 * Takes just the fields it actually reads (not the full StreamEvent) so a plain `events` table
 * row — no `id`/`timestamp`/`source` — can be passed straight in, see aggregateFinancialEvents
 * below. */
export function extractUnits(
  event: Pick<StreamEvent, 'type' | 'platform' | 'data'>,
  rates: Record<string, number>,
): number | null {
  const rate = (key: string, fallback = 0) => rates[key] ?? fallback;

  switch (event.type) {
    case 'cheer': {
      const bits = Number(event.data.bits ?? 0);
      return bits * rate('twitch.cheer.bit', DEFAULT_RATES['twitch.cheer.bit']);
    }
    case 'subscribe': {
      if (event.platform === 'twitch') {
        const tier = String(event.data.tier ?? '1000');
        return rate(`twitch.subscribe.tier.${tier}`, DEFAULT_RATES['twitch.subscribe.tier.1000']);
      }
      if (event.platform === 'youtube') {
        return rate('youtube.subscribe', DEFAULT_RATES['youtube.subscribe']);
      }
      return null;
    }
    case 'subscribe.gift': {
      if (event.platform !== 'twitch') return null;
      const total = Number(event.data.total ?? 1);
      const tier = String(event.data.tier ?? '1000');
      return (
        total * rate(`twitch.subscribe.tier.${tier}`, DEFAULT_RATES['twitch.subscribe.tier.1000'])
      );
    }
    case 'superchat': {
      // amountMicros is denominated in event.data.currency, not necessarily the configured unit
      const amountMicros = Number(event.data.amountMicros ?? 0);
      return amountMicros / 1_000_000 / currencyRate(rates, event.data.currency);
    }
    case 'gift': {
      if (event.platform === 'youtube') {
        const giftCount = Number(event.data.giftCount ?? 0);
        return (
          giftCount * rate('youtube.gift.membership', DEFAULT_RATES['youtube.gift.membership'])
        );
      }
      if (event.platform === 'tiktok') {
        const diamonds = Number(event.data.diamondCount ?? 0) * Number(event.data.repeatCount ?? 1);
        return diamonds * rate('tiktok.gift.diamond', DEFAULT_RATES['tiktok.gift.diamond']);
      }
      return null;
    }
    case 'donation': {
      const amount = Number(event.data.amount ?? event.data.amountUsd ?? 0);
      return event.data.currency ? amount / currencyRate(rates, event.data.currency) : amount;
    }
    default:
      return null;
  }
}

export async function addUnits(db: Database, periodKey: string, units: number): Promise<number> {
  const [row] = await db
    .insert(tipCupTotals)
    .values({ periodKey, totalUnits: units })
    .onConflictDoUpdate({
      target: tipCupTotals.periodKey,
      set: { totalUnits: sql`${tipCupTotals.totalUnits} + ${units}`, updatedAt: new Date() },
    })
    .returning();
  return row.totalUnits;
}

export async function getTotal(db: Database, periodKey: string): Promise<number> {
  const [row] = await db.select().from(tipCupTotals).where(eq(tipCupTotals.periodKey, periodKey));
  return row?.totalUnits ?? 0;
}

export async function resetTotal(db: Database, periodKey: string): Promise<void> {
  await db
    .insert(tipCupTotals)
    .values({ periodKey, totalUnits: 0 })
    .onConflictDoUpdate({
      target: tipCupTotals.periodKey,
      set: { totalUnits: 0, updatedAt: new Date() },
    });
}

export interface AggregateFilter {
  /** Defaults to every FINANCIAL_EVENT_TYPES member. */
  types?: string[];
  /** Defaults to every platform. */
  platforms?: string[];
}

/** Sums extractUnits() over every financial event in [from, to) matching an optional
 * type/platform filter, using the current tip-cup conversion config. Separate from
 * addUnits/getTotal's running `tip_cup_totals` counter — that one only tracks the current fixed
 * reset-period (session/daily/monthly/all-time), not an arbitrary caller-chosen range. Powers
 * the dashboard Overview page's month-navigable stat cards (e.g. filtering to
 * types=donation,superchat for "Tips", or types=gift&platforms=tiktok for "TikTok Gifts", to
 * keep unrelated monetization sources from blending into one number). */
export async function aggregateFinancialEvents(
  db: Database,
  from: Date,
  to: Date,
  filter: AggregateFilter = {},
): Promise<{ total: number; unitLabel: string }> {
  const config = await getTipCupConfig(db);
  const types = filter.types?.length ? filter.types : [...FINANCIAL_EVENT_TYPES];
  const conditions = [
    inArray(events.type, types),
    gte(events.createdAt, from),
    lt(events.createdAt, to),
  ];
  if (filter.platforms?.length) conditions.push(inArray(events.platform, filter.platforms));

  const rows = await db
    .select({ type: events.type, platform: events.platform, data: events.data })
    .from(events)
    .where(and(...conditions));

  let total = 0;
  for (const row of rows) {
    const units = extractUnits(
      {
        type: row.type as StreamEvent['type'],
        platform: row.platform as StreamEvent['platform'],
        data: (row.data ?? {}) as Record<string, unknown>,
      },
      config.conversionRates,
    );
    if (units !== null) total += units;
  }

  return { total: Math.round(total * 100) / 100, unitLabel: config.unitLabel };
}
