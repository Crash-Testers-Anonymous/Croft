/**
 * Ko-fi webhook receiver. Ko-fi POSTs `application/x-www-form-urlencoded`
 * with a single `data` field containing a JSON string — see
 * https://ko-fi.com/manage/webhooks. verification_token is the per-account
 * secret Ko-fi includes in every payload; compare it to our stored secret
 * rather than trusting the request unauthenticated.
 */
import { createHash } from 'node:crypto';
import { asyncHandler } from '@streamtool/shared';
import type { Router } from 'express';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';
import { isDuplicateDelivery } from '../webhook-dedupe.js';

interface KofiConfig {
  verificationToken?: string;
}

interface KofiPayload {
  verification_token: string;
  message_id: string;
  timestamp: string;
  type: 'Donation' | 'Subscription' | 'Commission' | 'Shop Order';
  is_public: boolean;
  from_name: string;
  message?: string;
  amount: string;
  currency: string;
  email?: string;
  tier_name?: string;
  is_subscription_payment: boolean;
  is_first_subscription_payment: boolean;
}

const MAX_AGE_MS = 5 * 60 * 1000;
const DEDUPE_TTL_SECONDS = 24 * 60 * 60;

function create(deps: IntegrationDeps): RunningIntegration {
  let connected = false;
  const config = deps.config as KofiConfig;

  return {
    name: 'kofi',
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
          const raw = (req.body as { data?: string }).data;
          if (!raw) {
            res.status(400).json({ error: 'missing data field' });
            return;
          }
          let payload: KofiPayload;
          try {
            payload = JSON.parse(raw);
          } catch {
            res.status(400).json({ error: 'malformed data field' });
            return;
          }
          if (!secretsMatch(payload.verification_token, config.verificationToken)) {
            res.status(401).json({ error: 'invalid verification token' });
            return;
          }

          const sentAt = Date.parse(payload.timestamp);
          if (!Number.isFinite(sentAt) || Date.now() - sentAt > MAX_AGE_MS) {
            res.status(400).json({ error: 'stale or missing timestamp' });
            return;
          }
          if (payload.message_id) {
            const duplicate = await isDuplicateDelivery(
              deps.redis,
              'kofi',
              payload.message_id,
              DEDUPE_TTL_SECONDS,
            );
            if (duplicate) {
              res.status(200).json({ ok: true, duplicate: true });
              return;
            }
          }

          const type = payload.is_subscription_payment ? 'subscribe' : 'donation';
          const userId = payload.email
            ? `kofi:${createHash('sha256').update(payload.email).digest('hex').slice(0, 16)}`
            : syntheticUserId(payload.from_name);
          await deps.publish({
            platform: 'kofi',
            type,
            source: {
              userId,
              username: payload.from_name,
              displayName: payload.from_name,
            },
            data: {
              messageId: payload.message_id,
              amount: Number(payload.amount),
              currency: payload.currency,
              message: payload.message,
              tier: payload.tier_name,
              isFirstSubscriptionPayment: payload.is_first_subscription_payment,
              kofiType: payload.type,
            },
            raw: payload,
          });
          res.status(200).send('ok');
        }),
      );
    },
  };
}

export const kofiModule: IntegrationModule = {
  name: 'kofi',
  configSchema: {
    type: 'object',
    properties: { verificationToken: { type: 'string' } },
    required: ['verificationToken'],
  },
  secretFields: ['verificationToken'],
  create,
};
