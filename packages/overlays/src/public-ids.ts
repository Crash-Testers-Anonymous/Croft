/**
 * A donor without an account is known by e-mail (`paypal:<email>`), and everything sent to an
 * overlay can be read by whoever has its URL. Those ids leave this service as a stable hash: the
 * same donor always gets the same one, so an overlay can still tell donors apart and block one.
 */
import { createHash } from 'node:crypto';

const EMAIL_ID = /^([a-z]+:)?[^\s@:]+@[^\s@]+$/i;

export function publicUserId(id: string): string {
  const match = EMAIL_ID.exec(id);
  if (!match) return id;
  const hash = createHash('sha256').update(id.toLowerCase()).digest('hex').slice(0, 16);
  return `${match[1] ?? 'anon:'}${hash}`;
}

/** The JSON of anything sent to an overlay, with every `userId` in it made public. */
export function toOverlayJson(payload: unknown): string {
  return JSON.stringify(payload, (key, value) =>
    key === 'userId' && typeof value === 'string' ? publicUserId(value) : value,
  );
}
