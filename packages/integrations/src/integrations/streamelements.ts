/**
 * StreamElements webhook receiver. Configure a custom webhook in
 * StreamElements pointing at /integrations/streamelements/webhook, with the
 * secret set in this integration's config sent back as the `x-se-secret`
 * header on every request.
 */
import type { Router } from 'express';
import { asyncHandler } from '../async-handler.js';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';
import { isDuplicateDelivery, payloadDedupeKey } from '../webhook-dedupe.js';

const DEDUPE_TTL_SECONDS = 24 * 60 * 60;

interface StreamElementsConfig {
  secret?: string;
}

const TYPE_TO_EVENT: Record<string, { type: 'donation' | 'follow' | 'subscribe' | 'cheer' }> = {
  tip: { type: 'donation' },
  donation: { type: 'donation' },
  follow: { type: 'follow' },
  subscriber: { type: 'subscribe' },
  cheer: { type: 'cheer' },
};

function create(deps: IntegrationDeps): RunningIntegration {
  let connected = false;
  const config = deps.config as StreamElementsConfig;

  return {
    name: 'streamelements',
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
          if (!secretsMatch(req.header('x-se-secret'), config.secret)) {
            res.status(401).json({ error: 'invalid secret' });
            return;
          }
          const body = req.body as { type?: string; data?: Record<string, unknown> };
          const mapped = body.type ? TYPE_TO_EVENT[body.type] : undefined;
          if (!mapped) {
            res.status(202).json({ ignored: true });
            return;
          }
          const data = body.data ?? {};
          // StreamElements' custom-webhook payload shape isn't formally
          // documented; use an id-like field if the event carries one,
          // otherwise fall back to a hash of the mapped type plus the
          // fields we actually use — same collision trade-off as Throne's
          // fallback below.
          const naturalId = data._id ?? data.id ?? data.donationId ?? data.tipId;
          const dedupeId = naturalId
            ? String(naturalId)
            : payloadDedupeKey([
                body.type,
                data.username as string | undefined,
                data.amount as number | undefined,
                data.currency as string | undefined,
                data.message as string | undefined,
              ]);
          if (
            await isDuplicateDelivery(deps.redis, 'streamelements', dedupeId, DEDUPE_TTL_SECONDS)
          ) {
            res.status(200).json({ ok: true, duplicate: true });
            return;
          }
          // StreamElements includes a persistent platform userId for
          // follow/sub/cheer (they come from the linked Twitch/YouTube
          // account); tips from anonymous/guest donors don't have one, so
          // fall back to a hash rather than the attacker-chosen username.
          const username = String(data.username ?? 'unknown');
          const userId = data.userId ? String(data.userId) : syntheticUserId(username);
          await deps.publish({
            platform: 'streamelements',
            type: mapped.type,
            source: {
              userId,
              username,
              displayName: String(data.displayName ?? username),
            },
            data: {
              amount: data.amount,
              currency: data.currency,
              message: data.message,
              tier: data.tier,
            },
            raw: body,
          });
          res.status(200).json({ ok: true });
        }),
      );
    },
  };
}

export const streamElementsModule: IntegrationModule = {
  name: 'streamelements',
  configSchema: {
    type: 'object',
    properties: { secret: { type: 'string' } },
    required: ['secret'],
  },
  secretFields: ['secret'],
  create,
};
