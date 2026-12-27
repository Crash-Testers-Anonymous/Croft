/**
 * Settings of the screen games (catching, drop/plinko, stream avatars), shared by core (rules),
 * overlays (state) and the dashboard (forms). Stored as one JSONB row per game; every reader goes
 * through the normalize functions, so a missing or hand-edited row can never produce a negative
 * price or an unbounded crowd. Everything is off until the streamer turns it on.
 */

export type ScreenGame = 'catch' | 'drop' | 'avatars';
export const SCREEN_GAMES: ScreenGame[] = ['catch', 'drop', 'avatars'];

export type BallId = 'poke' | 'great' | 'ultra';
export const BALLS: { id: BallId; name: string; cost: number; rate: number }[] = [
  { id: 'poke', name: 'Poke Ball', cost: 10, rate: 0.3 },
  { id: 'great', name: 'Great Ball', cost: 25, rate: 0.5 },
  { id: 'ultra', name: 'Ultra Ball', cost: 50, rate: 0.75 },
];

export interface CatchSettings {
  enabled: boolean;
  autoSpawn: boolean;
  onlyWhileLive: boolean;
  intervalMinutes: number;
  durationSeconds: number;
  /** Highest National Dex number that can appear. */
  maxDexId: number;
  maxThrows: number;
  balls: Record<BallId, { cost: number; rate: number }>;
}

export interface DropSettings {
  enabled: boolean;
  parachute: boolean;
  plinko: boolean;
  entryCost: number;
  /** Per viewer, kept in the database so no trigger setting or restart can skip it. */
  cooldownSeconds: number;
  /** Points for a parachute landing dead on the target. */
  maxPoints: number;
  /** Target position across the screen, 0..1. */
  target: number;
  plinkoPoints: number;
  multipliers: number[];
  /** IANA zone that decides when "today's best" starts over. */
  timezone: string;
}

export type OutfitId =
  | 'default'
  | 'cap'
  | 'glasses'
  | 'headphones'
  | 'party'
  | 'cape'
  | 'wizard'
  | 'crown';

export const OUTFITS: { id: OutfitId; name: string; cost: number }[] = [
  { id: 'default', name: 'Plain', cost: 0 },
  { id: 'cap', name: 'Cap', cost: 100 },
  { id: 'glasses', name: 'Glasses', cost: 150 },
  { id: 'headphones', name: 'Headphones', cost: 250 },
  { id: 'party', name: 'Party hat', cost: 300 },
  { id: 'cape', name: 'Cape', cost: 500 },
  { id: 'wizard', name: 'Wizard hat', cost: 750 },
  { id: 'crown', name: 'Crown', cost: 1000 },
];

export interface AvatarSettings {
  enabled: boolean;
  maxOnScreen: number;
  /** A character leaves after this long without a chat message. */
  idleMinutes: number;
  hugs: boolean;
  outfitPrices: Record<OutfitId, number>;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const num = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const int = (v: unknown, fallback: number, min: number, max: number) =>
  Math.round(num(v, fallback, min, max));

const MAX_PRICE = 1_000_000;

export function normalizeCatchSettings(raw: unknown): CatchSettings {
  const r = obj(raw);
  const balls = obj(r.balls);
  return {
    enabled: bool(r.enabled, false),
    autoSpawn: bool(r.autoSpawn, true),
    onlyWhileLive: bool(r.onlyWhileLive, true),
    intervalMinutes: int(r.intervalMinutes, 15, 1, 240),
    durationSeconds: int(r.durationSeconds, 90, 15, 600),
    maxDexId: int(r.maxDexId, 151, 1, 2000),
    maxThrows: int(r.maxThrows, 3, 1, 20),
    balls: Object.fromEntries(
      BALLS.map((b) => {
        const set = obj(balls[b.id]);
        return [
          b.id,
          { cost: int(set.cost, b.cost, 0, MAX_PRICE), rate: num(set.rate, b.rate, 0, 1) },
        ];
      }),
    ) as CatchSettings['balls'],
  };
}

const DEFAULT_MULTIPLIERS = [10, 4, 2, 1, 2, 4, 10];

function timezone(v: unknown): string {
  if (typeof v !== 'string' || !v) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
    return v;
  } catch {
    return 'UTC';
  }
}

export function normalizeDropSettings(raw: unknown): DropSettings {
  const r = obj(raw);
  const m = r.multipliers;
  const multipliers =
    Array.isArray(m) && m.length >= 3 && m.length <= 13 && m.length % 2 === 1
      ? m.map((x) => num(x, 0, 0, 100))
      : DEFAULT_MULTIPLIERS;
  return {
    enabled: bool(r.enabled, false),
    parachute: bool(r.parachute, true),
    plinko: bool(r.plinko, true),
    entryCost: int(r.entryCost, 0, 0, MAX_PRICE),
    cooldownSeconds: int(r.cooldownSeconds, 60, 0, 3600),
    maxPoints: int(r.maxPoints, 100, 0, MAX_PRICE),
    target: num(r.target, 0.5, 0.1, 0.9),
    plinkoPoints: int(r.plinkoPoints, 5, 0, MAX_PRICE),
    multipliers,
    timezone: timezone(r.timezone),
  };
}

export function normalizeAvatarSettings(raw: unknown): AvatarSettings {
  const r = obj(raw);
  const prices = obj(r.outfitPrices);
  return {
    enabled: bool(r.enabled, false),
    maxOnScreen: int(r.maxOnScreen, 20, 1, 60),
    idleMinutes: int(r.idleMinutes, 10, 1, 240),
    hugs: bool(r.hugs, true),
    outfitPrices: Object.fromEntries(
      OUTFITS.map((o) => [o.id, o.id === 'default' ? 0 : int(prices[o.id], o.cost, 0, MAX_PRICE)]),
    ) as AvatarSettings['outfitPrices'],
  };
}
