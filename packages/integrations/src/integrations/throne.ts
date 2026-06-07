/**
 * Throne (wishlist gifting) webhook receiver. Throne posts JSON with a
 * shared secret sent back as the `x-throne-secret` header — same
 * shared-secret shape as the StreamElements receiver, since Throne has no
 * per-request signature scheme.
 */
import type { Router } from 'express';
import { asyncHandler } from '../async-handler.js';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';
import { isDuplicateDelivery, payloadDedupeKey } from '../webhook-dedupe.js';

const DEDUPE_TTL_SECONDS = 24 * 60 * 60;

interface ThroneConfig {
  secret?: string;
}

interface ThronePayload {
  sender_name?: string;
  item_name?: string;
  item_price?: number;
  currency?: string;
  message?: string;
}

function create(deps: IntegrationDeps): RunningIntegration {
  let connected = false;
  const config = deps.config as ThroneConfig;

  return {
    name: 'throne',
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
          if (!secretsMatch(req.header('x-throne-secret'), config.secret)) {
            res.status(401).json({ error: 'invalid secret' });
            return;
          }
          const payload = req.body as ThronePayload;
          // Throne sends no delivery id and no timestamp, so we fall back
          // to a hash of the gift's identifying fields. Trade-off: two
          // distinct gifts of the same item, from the same sender, for the
          // same price within the TTL window will also collapse into one —
          // acceptable here since Throne is alert/TTS-only (not
          // loyalty-authoritative, see the comment below).
          const dedupeId = payloadDedupeKey([
            payload.sender_name,
            payload.item_name,
            payload.item_price,
            payload.currency,
            payload.message,
          ]);
          if (await isDuplicateDelivery(deps.redis, 'throne', dedupeId, DEDUPE_TTL_SECONDS)) {
            res.status(200).json({ ok: true, duplicate: true });
            return;
          }
          const name = payload.sender_name ?? 'unknown';
          await deps.publish({
            platform: 'throne',
            type: 'gift',
            // Throne's payload has no persistent sender id — this platform
            // is not authoritative for loyalty_points, only for alerts/TTS.
            source: { userId: syntheticUserId(name), username: name, displayName: name },
            data: {
              item: payload.item_name,
              amount: payload.item_price,
              currency: payload.currency,
              message: payload.message,
            },
            raw: payload,
          });
          res.status(200).json({ ok: true });
        }),
      );
    },
  };
}

export const throneModule: IntegrationModule = {
  name: 'throne',
  configSchema: {
    type: 'object',
    properties: { secret: { type: 'string' } },
    required: ['secret'],
  },
  secretFields: ['secret'],
  create,
};
