/**
 * Tip-cup / support-meter aggregation. No single upstream event carries a
 * combined "how much has this stream made so far" total, so this keeps a
 * running counter (in `tip_cup_totals`, keyed by the current reset-period)
 * and normalizes every financial StreamEvent to one unit via configurable
 * per-source conversion rates (in `tip_cup_config`).
 */
import { type Database, tipCupConfig, tipCupTotals } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { eq, sql } from 'drizzle-orm';

export type ResetPeriod = 'session' | 'daily' | 'monthly' | 'all-time';

export interface TipCupConfig {
  resetPeriod: ResetPeriod;
  goalUnits: number;
  unitLabel: string;
  conversionRates: Record<string, number>;
}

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
  'donation.default': 1, // donation/superchat events already carry a real currency amount
};

const CONFIG_ROW_ID = 1;

export async function getTipCupConfig(db: Database): Promise<TipCupConfig> {
  const [row] = await db.select().from(tipCupConfig).where(eq(tipCupConfig.id, CONFIG_ROW_ID));
  if (row) {
    return {
      resetPeriod: row.resetPeriod as ResetPeriod,
      goalUnits: row.goalUnits,
      unitLabel: row.unitLabel,
      conversionRates: { ...DEFAULT_RATES, ...row.conversionRates },
    };
  }
  const [created] = await db
    .insert(tipCupConfig)
    .values({ id: CONFIG_ROW_ID, resetPeriod: 'session', goalUnits: 100, unitLabel: '$' })
    .returning();
  return {
    resetPeriod: created.resetPeriod as ResetPeriod,
    goalUnits: created.goalUnits,
    unitLabel: created.unitLabel,
    conversionRates: { ...DEFAULT_RATES, ...created.conversionRates },
  };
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
      ...(patch.goalUnits !== undefined ? { goalUnits: patch.goalUnits } : {}),
      ...(patch.unitLabel ? { unitLabel: patch.unitLabel } : {}),
      ...(patch.conversionRates ? { conversionRates: patch.conversionRates } : {}),
      updatedAt: new Date(),
    })
    .where(eq(tipCupConfig.id, CONFIG_ROW_ID));
  return getTipCupConfig(db);
}

let sessionStartedAt = new Date();

/** Called once at process start — "session" resets whenever the overlays service restarts. */
export function markSessionStart(): void {
  sessionStartedAt = new Date();
}

export function currentPeriodKey(resetPeriod: ResetPeriod, now = new Date()): string {
  switch (resetPeriod) {
    case 'session':
      return `session:${sessionStartedAt.toISOString()}`;
    case 'daily':
      return `daily:${now.toISOString().slice(0, 10)}`;
    case 'monthly':
      return `monthly:${now.toISOString().slice(0, 7)}`;
    case 'all-time':
      return 'all-time';
  }
}

/** Returns the number of configured units this event contributes, or null if it's not financial. */
export function extractUnits(event: StreamEvent, rates: Record<string, number>): number | null {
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
      const amountMicros = Number(event.data.amountMicros ?? 0);
      return (amountMicros / 1_000_000) * rate('donation.default', 1);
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
      return amount * rate('donation.default', 1);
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
