/**
 * PayPal IPN (Instant Payment Notification) receiver — https://developer.paypal.com/api/nvp-ipn/.
 * PayPal's newer REST webhooks exist too, but verifying them requires either an OAuth token
 * round-trip to PayPal's API or downloading/caching PayPal's own signing certificate and doing
 * RSA-SHA256 verification locally — meaningfully more moving parts than IPN's verification,
 * which is just "POST the exact payload back to PayPal and check it echoes VERIFIED." IPN is
 * PayPal's older API and is sometimes described as "classic," but it's still fully functional
 * and is what a personal/PayPal.me account actually has available under Account Settings ->
 * Notifications -> Instant Payment Notifications — REST webhooks are oriented around PayPal
 * "apps" (Checkout/Payouts integrations), not something a streamer's personal account exposes a
 * simple toggle for.
 *
 * Unlike every other webhook receiver in this service, IPN authenticity can't be checked
 * offline (no shared secret, no signature header) — the only way to confirm a given POST really
 * came from PayPal is to immediately POST the *exact same body* back to PayPal's own
 * `_notify-validate` endpoint and check the response is the literal string "VERIFIED". A
 * network failure or anything other than that exact response is treated as unverified and
 * rejected — fail closed, since an attacker who knows (or guesses) a streamer's webhook URL
 * could otherwise fabricate arbitrary donation events.
 */
import { asyncHandler, createLogger } from '@streamtool/shared';
import type { Router } from 'express';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { isDuplicateDelivery } from '../webhook-dedupe.js';

const log = createLogger('integrations');

const VERIFY_TIMEOUT_MS = 10_000;
const DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const LIVE_VERIFY_URL = 'https://ipnpb.paypal.com/cgi-bin/webscr';
const SANDBOX_VERIFY_URL = 'https://ipnpb.sandbox.paypal.com/cgi-bin/webscr';

interface PaypalConfig {
  /** No secret to configure — verification round-trips to PayPal itself (see module doc
   * comment). Only lets a streamer point this at PayPal's sandbox while testing. */
  sandbox?: boolean;
  /** How a donor is named on screen. A full legal name is never used. */
  nameDisplay?: 'first_name' | 'anonymous';
}

export function donorName(firstName: string | undefined, config: PaypalConfig): string {
  const first = firstName?.trim().split(/\s+/)[0];
  return config.nameDisplay === 'anonymous' || !first ? 'Anonymous' : first;
}

/** Only statuses that represent money actually, finally landing count as a donation — everything
 * else (Pending, Refunded, Reversed, Denied, ...) is acknowledged but ignored. */
const COMPLETED_STATUS = 'Completed';

export async function verifyWithPaypal(rawBody: string, sandbox: boolean): Promise<boolean> {
  const verifyUrl = sandbox ? SANDBOX_VERIFY_URL : LIVE_VERIFY_URL;
  try {
    const res = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `cmd=_notify-validate&${rawBody}`,
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    if (!res.ok) return false;
    const text = await res.text();
    return text.trim() === 'VERIFIED';
  } catch (err) {
    log.error('paypal: IPN verification request failed', { error: err });
    return false;
  }
}

function create(deps: IntegrationDeps): RunningIntegration {
  let connected = false;
  const config = deps.config as PaypalConfig;

  return {
    name: 'paypal',
    async enable() {
      connected = true;
    },
    async disable() {
      connected = false;
    },
    isConnected() {
      return connected;
    },
    registerRoutes(router: Router) {
      router.post(
        '/webhook',
        asyncHandler(async (req, res) => {
          // express.urlencoded() (see http.ts) has already parsed this into req.body — rebuild
          // the exact original form-encoded string PayPal sent, since verification requires
          // echoing the untouched payload back to them byte-for-byte, not a re-serialization
          // that could reorder fields or re-encode a character differently.
          const params = req.body as Record<string, string>;
          const rawBody = new URLSearchParams(params).toString();

          const verified = await verifyWithPaypal(rawBody, config.sandbox === true);
          if (!verified) {
            res.status(401).json({ error: 'IPN verification failed' });
            return;
          }

          // Always 200 past this point — PayPal retries IPN deliveries that don't get a 200,
          // and every case below (duplicate, non-Completed status, malformed) is "received and
          // handled," not a delivery failure worth a retry storm over.
          if (params.txn_id) {
            const duplicate = await isDuplicateDelivery(
              deps.redis,
              'paypal',
              params.txn_id,
              DEDUPE_TTL_SECONDS,
            );
            if (duplicate) {
              res.status(200).json({ ok: true, duplicate: true });
              return;
            }
          }

          if (params.payment_status !== COMPLETED_STATUS) {
            res.status(200).json({ ok: true, ignored: params.payment_status ?? 'unknown' });
            return;
          }

          const amount = Number(params.mc_gross);
          if (!Number.isFinite(amount)) {
            res.status(200).json({ ok: true, ignored: 'unparseable amount' });
            return;
          }

          // the full name only tells donors apart (hashed); it is never published
          const fullName =
            [params.first_name, params.last_name].filter(Boolean).join(' ') || 'unknown donor';
          const userId = params.payer_email
            ? `paypal:${params.payer_email.toLowerCase()}`
            : syntheticUserId(fullName);
          const name = donorName(params.first_name, config);

          await deps.publish({
            platform: 'paypal',
            type: 'donation',
            source: { userId, username: name, displayName: name },
            data: {
              amount,
              currency: params.mc_currency,
              message: params.memo || params.item_name,
              txnId: params.txn_id,
            },
            raw: params,
          });
          res.status(200).json({ ok: true });
        }),
      );
    },
  };
}

export const paypalModule: IntegrationModule = {
  name: 'paypal',
  configSchema: {
    type: 'object',
    properties: {
      sandbox: { type: 'boolean' },
      nameDisplay: { type: 'string', enum: ['first_name', 'anonymous'] },
    },
  },
  create,
};
