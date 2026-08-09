/**
 * Redis-backed replay protection for the webhook receiver. Kick (like every webhook provider)
 * retries deliveries on timeout/5xx, so without this a single chat message/follow/sub could
 * trigger duplicate actions, loyalty awards, or TTS. Duplicated from packages/integrations/src/
 * webhook-dedupe.ts rather than shared — matches this package's own identity.ts precedent for
 * small, self-contained helpers with no cross-package dependency.
 */
import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

export const DEFAULT_DEDUPE_TTL_SECONDS = 24 * 60 * 60;

/** Atomically claims `dedupeId`. Returns true if this delivery has already been seen (the caller
 * should short-circuit and respond success without reprocessing), false if it's new. */
export async function isDuplicateDelivery(
  redis: Redis,
  dedupeId: string,
  ttlSeconds = DEFAULT_DEDUPE_TTL_SECONDS,
): Promise<boolean> {
  const key = `kick:webhook:seen:${dedupeId}`;
  const claimed = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
  return claimed === null;
}

/** Fallback dedupe key for a delivery with no event/message id — hashes the raw body bytes so
 * identical retries collapse to the same key. */
export function payloadDedupeKey(body: Buffer): string {
  return createHash('sha256').update(body).digest('hex');
}
