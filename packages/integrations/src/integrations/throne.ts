/**
 * Throne (wishlist gifting) webhook receiver. Throne posts JSON with a
 * shared secret sent back as the `x-throne-secret` header — same
 * shared-secret shape as the StreamElements receiver, since Throne has no
 * per-request signature scheme.
 */
import type { Router } from 'express';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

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
      router.post('/webhook', async (req, res) => {
        if (!config.secret || req.header('x-throne-secret') !== config.secret) {
          res.status(401).json({ error: 'invalid secret' });
          return;
        }
        const payload = req.body as ThronePayload;
        const name = payload.sender_name ?? 'unknown';
        await deps.publish({
          platform: 'throne',
          type: 'gift',
          source: { userId: name, username: name, displayName: name },
          data: {
            item: payload.item_name,
            amount: payload.item_price,
            currency: payload.currency,
            message: payload.message,
          },
          raw: payload,
        });
        res.status(200).json({ ok: true });
      });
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
