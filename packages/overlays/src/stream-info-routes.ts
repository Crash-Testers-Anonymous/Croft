/** REST API for the subathon clock and goals, used by their overlays and the dashboard. */
import {
  controlSubathon,
  type Database,
  getCountdown,
  getSubathon,
  parseDuration,
  type SubathonCommand,
  setCountdown,
  subathonSnapshot,
} from '@streamtool/db';
import { asyncHandler } from '@streamtool/shared';
import type { Express, RequestHandler } from 'express';
import { GOAL_KINDS, type GoalKind, goalConfigs, goalViews } from './goals.js';
import { getSettings } from './settings.js';
import { refreshGoals } from './support-tracker.js';
import { getSupporters } from './supporters.js';
import { pushToOverlay } from './ws-server.js';

const MAX_COUNTDOWN_MS = 86_400_000;

/** The command in a request body, or an error message. */
export function toSubathonCommand(body: {
  command?: unknown;
  duration?: unknown;
}): SubathonCommand | string {
  const { command } = body;
  const text = typeof body.duration === 'string' ? body.duration : '';
  const ms = text ? parseDuration(text) : null;
  if (text && ms === null) return 'That is not a duration. Try 90s, 5m or 1h30m.';
  if (command === 'pause' || command === 'resume' || command === 'stop') return { command };
  if (command === 'start') return { command, ms: ms ?? undefined };
  if (command === 'add') return ms ? { command, ms } : 'Say how much time to add, like 5m.';
  return 'command must be start, pause, resume, add or stop';
}

export function registerStreamInfoRoutes(
  app: Express,
  db: Database,
  requireToken: RequestHandler,
): void {
  app.get(
    '/overlays/subathon/state',
    asyncHandler(async (_req, res) => {
      res.json(subathonSnapshot(await getSubathon(db)));
    }),
  );

  app.post(
    '/overlays/subathon/control',
    requireToken,
    asyncHandler(async (req, res) => {
      const command = toSubathonCommand(req.body ?? {});
      if (typeof command === 'string') return res.status(400).json({ error: command });
      const result = await controlSubathon(db, command);
      if (result.error) return res.status(409).json({ error: result.error });
      const snapshot = subathonSnapshot(result.clock);
      pushToOverlay('subathon', 'subathon.update', { ...snapshot });
      res.json(snapshot);
    }),
  );

  app.get(
    '/overlays/countdown',
    asyncHandler(async (_req, res) => {
      res.json(await getCountdown(db));
    }),
  );

  app.post(
    '/overlays/countdown',
    requireToken,
    asyncHandler(async (req, res) => {
      const text = typeof req.body?.duration === 'string' ? req.body.duration.trim() : '';
      const ms = text ? parseDuration(text) : null;
      if (text && (ms === null || ms <= 0 || ms > MAX_COUNTDOWN_MS)) {
        return res.status(400).json({ error: 'Use a time up to 24h, like 90s, 10m or 1h.' });
      }
      const snapshot = await setCountdown(db, ms);
      pushToOverlay('screens', 'countdown.update', { ...snapshot });
      res.json(snapshot);
    }),
  );

  app.get(
    '/overlays/supporters',
    asyncHandler(async (req, res) => {
      res.json(await getSupporters(db, req.query.scope === 'all-time' ? 'all-time' : 'stream'));
    }),
  );

  app.get(
    '/overlays/goals/state',
    asyncHandler(async (_req, res) => {
      const configs = goalConfigs(await getSettings(db, 'goals'));
      res.json({ goals: await goalViews(db, configs, false) });
    }),
  );

  app.post(
    '/overlays/goals/reset',
    requireToken,
    asyncHandler(async (req, res) => {
      const kind = req.body?.kind as GoalKind;
      if (!GOAL_KINDS.includes(kind)) return res.status(400).json({ error: 'unknown goal' });
      res.json({ goals: await refreshGoals(db, kind) });
    }),
  );
}
