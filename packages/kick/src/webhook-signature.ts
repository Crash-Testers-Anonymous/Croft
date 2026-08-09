/**
 * Verifies an inbound Kick webhook delivery is actually signed by Kick.
 *
 * UNVERIFIED AGAINST A LIVE KICK ACCOUNT. Kick's documented webhook model signs each delivery
 * asymmetrically (Kick signs with their own private key; a receiver verifies against a PUBLIC
 * key Kick publishes) rather than a shared-secret HMAC — this is a deliberate departure from the
 * original packages/integrations/src/integrations/kick.ts (now removed), which used an
 * operator-pasted HMAC secret as an explicitly-flagged stand-in because Kick's real signing
 * mechanism hadn't been confirmed at the time. That stand-in doesn't actually correspond to
 * anything configurable in Kick's real Developer dashboard (Kick has no "webhook signing key"
 * field to paste), so it could never have worked against a real delivery. This implementation is
 * closer to Kick's actual documented behavior, but every specific below is still unconfirmed:
 *
 *   - Public key endpoint: assumed `https://api.kick.com/public/v1/public-key`.
 *   - Signature header: assumed `Kick-Event-Signature` (base64-encoded RSA-SHA256 signature).
 *   - Message id / timestamp headers: assumed `Kick-Event-Message-Id` / `Kick-Event-Message-
 *     Timestamp`, mirroring Twitch EventSub's `Twitch-Eventsub-Message-*` naming convention,
 *     which Kick's API design is documented to broadly resemble.
 *   - Signed-string construction: assumed `${messageId}.${timestamp}.${rawBody}`, matching the
 *     same Twitch-EventSub-shaped convention.
 *
 * Confirm all four against a real Kick Developer app + live webhook delivery before relying on
 * this in production — capture actual headers from an unverified request first (log them, don't
 * guess twice) rather than assuming this file's guesses are already right.
 */
import { createPublicKey, verify as verifySignatureRaw } from 'node:crypto';
import { createLogger } from '@streamtool/shared';

const log = createLogger('kick');

const PUBLIC_KEY_URL = 'https://api.kick.com/public/v1/public-key';

// Cached for the life of the process — Kick's signing key is not expected to rotate often enough
// to justify a fetch per webhook delivery. A restart picks up any rotation.
let cachedPublicKeyPem: string | null = null;

async function fetchPublicKey(): Promise<string | null> {
  if (cachedPublicKeyPem) return cachedPublicKeyPem;
  try {
    const res = await fetch(PUBLIC_KEY_URL);
    if (!res.ok) {
      log.error('failed to fetch kick webhook public key', { status: res.status });
      return null;
    }
    const body = (await res.json()) as { data?: { public_key?: string } };
    const pem = body.data?.public_key;
    if (!pem) {
      log.error('kick public-key response had no public_key field');
      return null;
    }
    cachedPublicKeyPem = pem;
    return pem;
  } catch (err) {
    log.error('error fetching kick webhook public key', { error: err });
    return null;
  }
}

export interface KickWebhookHeaders {
  messageId?: string;
  timestamp?: string;
  signature?: string;
}

export function extractWebhookHeaders(headers: {
  get(name: string): string | null | undefined;
}): KickWebhookHeaders {
  return {
    messageId: headers.get('kick-event-message-id') ?? undefined,
    timestamp: headers.get('kick-event-message-timestamp') ?? undefined,
    signature: headers.get('kick-event-signature') ?? undefined,
  };
}

/** Verifies `rawBody` was actually signed by Kick, using the message-id/timestamp/signature
 * headers Kick attaches to every delivery (see this file's own header comment for exactly which
 * specifics are unconfirmed). Fails closed: any missing header, an unfetchable public key, or an
 * invalid signature all return false — never treated as "skip verification." */
export async function verifyWebhookSignature(
  rawBody: Buffer,
  headers: KickWebhookHeaders,
): Promise<boolean> {
  if (!headers.messageId || !headers.timestamp || !headers.signature) return false;
  const publicKeyPem = await fetchPublicKey();
  if (!publicKeyPem) return false;

  try {
    const signedString = `${headers.messageId}.${headers.timestamp}.${rawBody.toString('utf8')}`;
    const publicKey = createPublicKey(publicKeyPem);
    return verifySignatureRaw(
      'RSA-SHA256',
      Buffer.from(signedString, 'utf8'),
      publicKey,
      Buffer.from(headers.signature, 'base64'),
    );
  } catch (err) {
    log.error('kick webhook signature verification threw', { error: err });
    return false;
  }
}
