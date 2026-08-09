/** Stable pseudo-identity for events whose payload has no persistent user id — a free-text
 * display name is attacker-chosen and would let two same-named users collide into one
 * loyalty_points balance if used directly as userId. Duplicated per-service (see packages/
 * integrations/src/identity.ts and packages/public-api/src/identity.ts) rather than shared —
 * matches the existing convention for this specific helper. */
import { createHash } from 'node:crypto';

export function syntheticUserId(seed: string): string {
  return `anon:${createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
}
