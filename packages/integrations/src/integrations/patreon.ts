/**
 * Patreon webhook receiver. Patreon signs the raw request body with
 * HMAC-MD5 using the webhook's own secret, sent as `X-Patreon-Signature`
 * (hex) — see https://docs.patreon.com/#webhooks. We only care about pledge
 * create/update, normalized to a `subscribe` StreamEvent.
 */
import { createHash, createHmac } from 'node:crypto';
import { asyncHandler } from '@streamtool/shared';
import type { Request, Router } from 'express';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';
import { isDuplicateDelivery } from '../webhook-dedupe.js';

const DEDUPE_TTL_SECONDS = 24 * 60 * 60;

interface PatreonConfig {
  webhookSecret?: string;
}

interface JsonApiPayload {
  data: {
    attributes: Record<string, unknown>;
    relationships?: { patron?: { data?: { id: string } } };
  };
  included?: Array<{ id: string; type: string; attributes: Record<string, unknown> }>;
}

export function verifySignature(req: Request, secret: string): boolean {
  const signature = req.header('x-patreon-signature');
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!rawBody) return false;
  const expected = createHmac('md5', secret).update(rawBody).digest('hex');
  return secretsMatch(signature, expected);
}

function create(deps: IntegrationDeps): RunningIntegration {
  let connected = false;
  const config = deps.config as PatreonConfig;

  return {
    name: 'patreon',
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
          if (!config.webhookSecret || !verifySignature(req, config.webhookSecret)) {
            res.status(401).json({ error: 'invalid signature' });
            return;
          }
          // Patreon doesn't send a delivery/event id header, so we fall
          // back to hashing the raw body: retries of the same delivery
          // resend byte-identical content, and the signature check above
          // already guarantees we're hashing an unmodified payload.
          const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
          if (rawBody) {
            const dedupeId = createHash('sha256').update(rawBody).digest('hex');
            if (await isDuplicateDelivery(deps.redis, 'patreon', dedupeId, DEDUPE_TTL_SECONDS)) {
              res.status(200).json({ ok: true, duplicate: true });
              return;
            }
          }
          const event = req.header('x-patreon-event') ?? '';
          if (
            !event.startsWith('members:pledge:create') &&
            !event.startsWith('members:pledge:update')
          ) {
            res.status(202).json({ ignored: true });
            return;
          }
          const payload = req.body as Partial<JsonApiPayload>;
          if (!payload?.data?.attributes) {
            res.status(400).json({ error: 'malformed payload' });
            return;
          }
          const patronId = payload.data.relationships?.patron?.data?.id;
          const patron = payload.included?.find((i) => i.type === 'user' && i.id === patronId);
          // First name only: full_name is often a legal name and this goes on stream.
          const { first_name: first, full_name: full } = patron?.attributes ?? {};
          const name =
            String(first || full || '')
              .trim()
              .split(/\s+/)[0] || 'unknown patron';

          await deps.publish({
            platform: 'patreon',
            type: 'subscribe',
            source: { userId: patronId ?? name, username: name, displayName: name },
            data: {
              amountCents: payload.data.attributes.currently_entitled_amount_cents,
              patronStatus: payload.data.attributes.patron_status,
              event,
            },
            raw: payload,
          });
          res.status(200).json({ ok: true });
        }),
      );
    },
  };
}

export const patreonModule: IntegrationModule = {
  name: 'patreon',
  configSchema: {
    type: 'object',
    properties: { webhookSecret: { type: 'string' } },
    required: ['webhookSecret'],
  },
  secretFields: ['webhookSecret'],
  create,
};
