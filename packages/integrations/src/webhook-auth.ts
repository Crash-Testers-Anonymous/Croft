/** Constant-time shared-secret comparison for webhook receivers — a plain `!==` leaks timing information an attacker can use to brute-force the secret byte by byte. */
import { timingSafeEqual } from 'node:crypto';

export function secretsMatch(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
