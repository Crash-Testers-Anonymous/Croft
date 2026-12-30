/** Dashboard API for the Twitch features (packages/core/src/twitch-tools). */
import { asyncHandler } from '@streamtool/shared';
import type { Express, Request, Response } from 'express';
import { ZodError, z } from 'zod';
import { ToolError } from '../twitch-tools/common.js';
import type { TwitchToolsService } from '../twitch-tools/index.js';
import { getSettings, SETTINGS_SCHEMAS, saveSettings } from '../twitch-tools/settings.js';
import { TwitchError } from '../twitch-tools/twitch-api.js';

/** Twitch's own limits, so a typo gets a clear answer before Twitch is asked. */
const channelReward = z.object({
  title: z.string().trim().min(1, 'Give the reward a title.').max(45, 'A title has 45 characters.'),
  cost: z.number().int().min(1, 'It has to cost at least 1 point.'),
  prompt: z.string().trim().max(200, 'A description has 200 characters.').optional(),
  backgroundColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i, 'A colour looks like #FF4FD8.')
    .optional(),
  enabled: z.boolean().default(false),
  cooldownSeconds: z.number().int().min(0).max(604_800, 'A cooldown is 7 days at most.').default(0),
  autoFulfill: z.boolean().default(true),
});

/** Turns a refusal or a Twitch failure into a message the dashboard can show. */
function handle(run: (req: Request, res: Response) => Promise<unknown>) {
  return asyncHandler(async (req, res) => {
    try {
      const body = await run(req, res);
      res.json(body ?? { ok: true });
    } catch (err) {
      if (err instanceof ToolError) res.status(409).json({ error: err.message });
      else if (err instanceof TwitchError) res.status(502).json({ error: err.message });
      else if (err instanceof ZodError) res.status(400).json({ error: err.issues[0]?.message });
      else throw err;
    }
  });
}

export function registerTwitchToolRoutes(app: Express, tools: TwitchToolsService): void {
  const { db } = tools;

  app.get(
    '/twitch-tools/settings/:feature',
    handle(async (req) => {
      const feature = String(req.params.feature);
      if (!Object.hasOwn(SETTINGS_SCHEMAS, feature)) throw new ToolError('Unknown feature.');
      return getSettings(db, feature as keyof typeof SETTINGS_SCHEMAS);
    }),
  );

  app.put(
    '/twitch-tools/settings/:feature',
    handle(async (req) => {
      const feature = String(req.params.feature);
      if (!Object.hasOwn(SETTINGS_SCHEMAS, feature)) throw new ToolError('Unknown feature.');
      const key = feature as keyof typeof SETTINGS_SCHEMAS;
      const saved = await saveSettings(db, key, req.body ?? {});
      tools.forgetSettings();
      return saved;
    }),
  );

  // --- Raid out (STREAM-24) ---

  app.get(
    '/raid-out',
    handle(async () => ({
      ...(await tools.raid.state()),
      settings: await getSettings(db, 'raid'),
      scopes: {
        follows: await tools.hasScope('user:read:follows'),
        raids: await tools.hasScope('channel:manage:raids'),
      },
    })),
  );
  app.get(
    '/raid-out/live',
    handle(async () => ({ channels: await tools.raid.followedLive() })),
  );
  app.post(
    '/raid-out/raid',
    handle(async (req) => tools.raid.raid(String(req.body?.login ?? ''))),
  );
  app.post(
    '/raid-out/vote',
    handle(async (req) => {
      const logins = Array.isArray(req.body?.logins) ? req.body.logins.map(String) : undefined;
      return tools.raid.startVote(logins?.length ? logins : undefined);
    }),
  );
  app.post(
    '/raid-out/cancel',
    handle(async () => tools.raid.cancel()),
  );

  // --- Ad breaks (STREAM-23) ---

  app.get(
    '/ad-breaks',
    handle(async () => ({
      ...(await tools.ads.state()),
      settings: await getSettings(db, 'ads'),
      scope: await tools.hasScope('channel:read:ads'),
    })),
  );

  // --- Panic button (STREAM-26) ---

  app.get(
    '/panic',
    handle(async () => ({
      ...(await tools.panic.state()),
      settings: await getSettings(db, 'panic'),
      scopes: {
        shield: await tools.hasScope('moderator:manage:shield_mode'),
        chat: await tools.hasScope('moderator:manage:chat_settings'),
      },
    })),
  );
  app.post(
    '/panic',
    handle(async () => tools.panic.activate('Started from the dashboard')),
  );
  app.post(
    '/panic/undo',
    handle(async (req) => tools.panic.undo(req.body?.force === true)),
  );
  app.post(
    '/panic/remove',
    handle(async (req) => {
      const ids = req.body?.ids;
      const action = req.body?.action ?? 'timeout';
      // Only what was shown and ticked: there is no "everyone".
      if (!(Array.isArray(ids) && ids.length && ids.every(Number.isInteger))) {
        throw new ToolError('Tick the accounts to remove.');
      }
      if (action !== 'timeout' && action !== 'ban') throw new ToolError('Unknown removal.');
      return tools.panic.remove(ids, action);
    }),
  );
  app.post(
    '/panic/lift',
    handle(async () => tools.panic.lift()),
  );

  // --- Temporary VIP (STREAM-33) ---

  app.get(
    '/temp-vips',
    handle(async () => ({
      ...(await tools.vip.state()),
      settings: await getSettings(db, 'vip'),
      scope: await tools.hasScope('channel:manage:vips'),
    })),
  );
  app.post(
    '/temp-vips/:id/remove',
    handle(async (req) => tools.vip.removeNow(Number(req.params.id))),
  );
  app.post(
    '/temp-vips/:id/extend',
    handle(async (req) => tools.vip.extend(Number(req.params.id), Number(req.body?.minutes))),
  );

  // --- Channel-point rewards (STREAM-148) ---

  app.get(
    '/channel-rewards',
    handle(async () => ({
      rewards: await tools.twitch.rewards(),
      scope: await tools.hasScope('channel:manage:redemptions'),
    })),
  );
  app.post(
    '/channel-rewards',
    handle(async (req) => tools.twitch.createReward(channelReward.parse(req.body))),
  );
  app.put(
    '/channel-rewards/:id',
    handle(async (req) => {
      if (typeof req.body?.enabled !== 'boolean') throw new ToolError('Say on or off.');
      return tools.twitch.setRewardEnabled(Number(req.params.id), req.body.enabled);
    }),
  );
  app.delete(
    '/channel-rewards/:id',
    handle(async (req) => tools.twitch.deleteReward(Number(req.params.id))),
  );
}
