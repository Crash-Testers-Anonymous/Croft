/**
 * Heart rate from the Croft Heart app, which reads a Bluetooth sensor on a computer near the
 * streamer: https://github.com/Crash-Testers-Anonymous/croft-heart. It posts `{ bpm }` with the key
 * from the Integrations page, and nothing but the key to check it. Only the hash of it is kept.
 */
import { createHash } from 'node:crypto';
import { asyncHandler } from '@streamtool/shared';
import type { Router } from 'express';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';

const MIN_GAP_MS = 1000;
const QUIET_MS = 15_000;

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as { keyHash?: string };
  let last = Number.NEGATIVE_INFINITY;

  return {
    name: 'heartrate',
    async enable() {},
    async disable() {
      last = Number.NEGATIVE_INFINITY;
    },
    isConnected() {
      return Date.now() - last < QUIET_MS;
    },
    registerRoutes(router: Router) {
      router.post(
        '/webhook',
        asyncHandler(async (req, res) => {
          const key = req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? '';
          if (!secretsMatch(createHash('sha256').update(key).digest('hex'), config.keyHash)) {
            res.status(401).json({ error: 'wrong key' });
            return;
          }
          const bpm = (req.body as { bpm?: unknown } | undefined)?.bpm;
          // Without a number the app only asks whether its key works.
          if (bpm === undefined) {
            res.json({ ok: true });
            return;
          }
          if (typeof bpm !== 'number' || !Number.isInteger(bpm) || bpm < 20 || bpm > 250) {
            res.status(400).json({ error: 'bpm must be a whole number from 20 to 250' });
            return;
          }
          const now = Date.now();
          if (now - last >= MIN_GAP_MS) {
            last = now;
            await deps.publish({
              platform: 'heartrate',
              type: 'heartrate.update',
              source: { userId: 'streamer', username: 'streamer', displayName: 'streamer' },
              data: { bpm },
            });
          }
          res.json({ ok: true });
        }),
      );
    },
  };
}

export const heartRateModule: IntegrationModule = { name: 'heartrate', create };
