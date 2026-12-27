/** Dashboard API for the Twitch features (packages/core/src/twitch-tools). */
import { asyncHandler } from '@streamtool/shared';
import type { Express, Request, Response } from 'express';
import { ZodError } from 'zod';
import { ToolError } from '../twitch-tools/common.js';
import type { TwitchToolsService } from '../twitch-tools/index.js';
import { getSettings, SETTINGS_SCHEMAS, saveSettings } from '../twitch-tools/settings.js';
import { TwitchError } from '../twitch-tools/twitch-api.js';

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
      return saveSettings(db, key, req.body ?? {});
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
}
