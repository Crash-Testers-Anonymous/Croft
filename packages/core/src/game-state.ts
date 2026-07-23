/**
 * Redis-backed pending state for duel and votekick (#31 in STREAMER_FEATURE_BACKLOG.md) — both
 * are inherently short-lived (a duel challenge expires in 60s, a votekick's window is a few
 * minutes at most) and don't need to survive a restart, so this is TTL'd Redis state rather than
 * a DB table, same reasoning as packages/shared/src/first-time-chatters.ts and
 * packages/integrations/src/webhook-dedupe.ts. Unlike first-time-chatters.ts, this lives in
 * `core` (not `@streamtool/shared`) since duel/votekick are chat-command action steps that only
 * ever run inside core — there's no cross-process publishEvent-time coupling here.
 */
import type { Redis } from 'ioredis';

const DUEL_KEY_PREFIX = 'streamtool:duel:';
const VOTEKICK_KEY_PREFIX = 'streamtool:votekick:';

export const DUEL_TIMEOUT_SECONDS = 60;

interface DuelChallenge {
  challengerId: string;
  challengerUsername: string;
  amount: number;
}

function duelKey(platform: string, targetId: string): string {
  return `${DUEL_KEY_PREFIX}${platform}:${targetId}`;
}

/**
 * Creates a pending duel challenge against `targetId`. Uses `SET ... NX` (not a plain `SET`) so a
 * challenger double-pressing !duel (or two people challenging the same target back-to-back)
 * can't silently overwrite an in-flight challenge's amount/TTL — the second attempt is rejected
 * (returns false) rather than quietly replacing the first. Returns true if the challenge was
 * created, false if the target already has one pending (from anyone).
 */
export async function createDuelChallenge(
  redis: Redis,
  platform: string,
  targetId: string,
  challenge: DuelChallenge,
): Promise<boolean> {
  const result = await redis.set(
    duelKey(platform, targetId),
    JSON.stringify(challenge),
    'EX',
    DUEL_TIMEOUT_SECONDS,
    'NX',
  );
  return result === 'OK';
}

/**
 * Looks up and atomically removes any pending challenge against `targetId` — resolution
 * (accept or decline) always consumes the challenge so it can't be resolved twice. Returns null
 * if there's no pending challenge (never issued, already resolved, or expired).
 */
export async function takeDuelChallenge(
  redis: Redis,
  platform: string,
  targetId: string,
): Promise<DuelChallenge | null> {
  const key = duelKey(platform, targetId);
  const raw = await redis.get(key);
  if (!raw) return null;
  await redis.del(key);
  try {
    return JSON.parse(raw) as DuelChallenge;
  } catch {
    return null;
  }
}

function votekickKey(platform: string, targetId: string): string {
  return `${VOTEKICK_KEY_PREFIX}${platform}:${targetId}`;
}

/**
 * Records one vote from `voterId` against `targetId`, opening a new votekick (with the given
 * window) if none is currently active. Returns the new total vote count. A Redis Set naturally
 * dedupes repeat votes from the same voter — `SADD` returning 0 new members added means "you
 * already voted," but the caller still gets the CURRENT count via SCARD, not a signal that
 * nothing happened, so `!votekick` can always report "3/5 votes" even to a repeat voter.
 */
export async function recordVotekickVote(
  redis: Redis,
  platform: string,
  targetId: string,
  voterId: string,
  windowSeconds: number,
): Promise<number> {
  const key = votekickKey(platform, targetId);
  await redis.sadd(key, voterId);
  // Refresh the TTL on every vote, not just the first — a votekick that's actively gaining votes
  // shouldn't expire out from under it partway through its own window just because the window
  // started counting from the very first vote. EXPIRE (not a fresh SET) preserves the existing
  // member set.
  await redis.expire(key, windowSeconds);
  return redis.scard(key);
}

/** Clears an active votekick — called once it passes (so a stray extra vote right after can't
 * re-trigger mod.timeout a second time) or could be exposed as a manual mod override later. */
export async function clearVotekick(
  redis: Redis,
  platform: string,
  targetId: string,
): Promise<void> {
  await redis.del(votekickKey(platform, targetId));
}
