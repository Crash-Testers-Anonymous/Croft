/**
 * StreamElements webhook receiver. Configure a custom webhook in
 * StreamElements pointing at /integrations/streamelements/webhook, with the
 * secret set in this integration's config sent back as the `x-se-secret`
 * header on every request.
 */
import type { Router } from 'express';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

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
      router.post('/webhook', async (req, res) => {
        if (!config.secret || req.header('x-se-secret') !== config.secret) {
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
        await deps.publish({
          platform: 'streamelements',
          type: mapped.type,
          source: {
            userId: String(data.username ?? data.userId ?? 'unknown'),
            username: String(data.username ?? 'unknown'),
            displayName: String(data.displayName ?? data.username ?? 'unknown'),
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
      });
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
