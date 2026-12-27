/**
 * Where a drop ends is decided here from a seed, before the overlay animates anything. The overlay
 * only draws a path to the landing it is given, so what is on screen and what is scored agree.
 */

/** mulberry32: small, seedable, good enough for a chat game. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Positions are fractions of the screen width. */
export function parachute(seed: number): { start: number; landing: number } {
  const next = seeded(seed);
  const place = () => Math.round((0.05 + next() * 0.9) * 10_000) / 10_000;
  return { start: place(), landing: place() };
}

/** Distance from the target at which a landing is worth nothing. */
const SCORING_RANGE = 0.4;

export function proximityScore(landing: number, target: number, maxPoints: number): number {
  return Math.round(maxPoints * Math.max(0, 1 - Math.abs(landing - target) / SCORING_RANGE));
}

/** One left (false) or right (true) bounce per peg row; the slot is the number of rights. */
export function plinko(seed: number, rows: number): { path: boolean[]; slot: number } {
  const next = seeded(seed);
  const path = Array.from({ length: rows }, () => next() >= 0.5);
  return { path, slot: path.filter(Boolean).length };
}

/** YYYY-MM-DD in `timeZone`. */
export function dayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
