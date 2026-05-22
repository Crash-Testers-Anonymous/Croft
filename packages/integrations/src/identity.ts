/** Stable pseudo-identity for platforms whose webhook payload has no persistent user id — a free-text display name is attacker-chosen and would let two same-named donors collide into one loyalty_points balance if used directly as userId. */
import { createHash } from 'node:crypto';

export function syntheticUserId(seed: string): string {
  return `anon:${createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
}
