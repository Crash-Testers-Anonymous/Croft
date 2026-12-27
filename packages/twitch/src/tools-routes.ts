/**
 * Helix calls core needs an answer from (raid out, ad schedule, shield mode, chat settings, VIPs,
 * bans). core owns the logic and state; this only talks to Twitch. Fire-and-forget actions stay on
 * the Redis command channel (commands.ts).
 */
import { asyncHandler, createLogger } from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';
import express, { type Request, type Response, type Router } from 'express';
import * as api from './api.js';
import type { HttpDeps } from './http.js';

const log = createLogger('twitch');

/** Twitch's own words when it refuses ("The user is not live"), for the dashboard to show. */
export function twitchErrorMessage(err: unknown): string {
  const body = (err as { body?: unknown } | null)?.body;
  if (typeof body === 'string') {
    try {
      const message = (JSON.parse(body) as { message?: unknown }).message;
      if (typeof message === 'string' && message) return message;
    } catch {
      // not JSON — fall through to the error's own message
    }
  }
  return err instanceof Error ? err.message.slice(0, 300) : 'Twitch request failed';
}

interface Session {
  api: ApiClient;
  broadcasterId: string;
  moderatorId: string;
}

export function createToolsRouter(deps: HttpDeps): Router {
  const router = express.Router();

  const route = (handler: (s: Session, req: Request) => Promise<unknown>) =>
    asyncHandler(async (req: Request, res: Response) => {
      if (!deps.api) return res.status(409).json({ error: 'streamer account not connected' });
      try {
        const result = await handler(
          {
            api: deps.api,
            broadcasterId: deps.broadcasterId,
            moderatorId: deps.moderatorId ?? deps.broadcasterId,
          },
          req,
        );
        res.json(result ?? { ok: true });
      } catch (err) {
        log.warn('twitch tools request failed', { path: req.path, error: err });
        // 502: Twitch said no. 504: nobody knows whether it happened.
        const status = Number((err as { statusCode?: unknown }).statusCode);
        res
          .status(status >= 400 && status < 500 ? 502 : 504)
          .json({ error: twitchErrorMessage(err) });
      }
    });

  router.get(
    '/followed-live',
    route(async (s) => {
      const { data } = await s.api.streams.getFollowedStreams(s.broadcasterId, { limit: 100 });
      return data.map((stream) => ({
        userId: stream.userId,
        login: stream.userName,
        name: stream.userDisplayName,
        game: stream.gameName,
        title: stream.title,
        viewers: stream.viewers,
      }));
    }),
  );

  router.get(
    '/users/:login',
    route(async (s, req) => {
      const user = await s.api.users.getUserByName(req.params.login);
      return { user: user ? { id: user.id, login: user.name, name: user.displayName } : null };
    }),
  );

  router.post(
    '/raid',
    route(async (s, req) => {
      await s.api.raids.startRaid(s.broadcasterId, String(req.body.toId));
    }),
  );

  router.delete(
    '/raid',
    route(async (s) => {
      await s.api.raids.cancelRaid(s.broadcasterId);
    }),
  );

  router.get(
    '/ads',
    route(async (s) => {
      const schedule = await s.api.channels.getAdSchedule(s.broadcasterId);
      return {
        nextAdAt: schedule.nextAdDate?.toISOString() ?? null,
        durationSeconds: schedule.duration,
      };
    }),
  );

  router.get(
    '/shield',
    route((s) =>
      s.api.asUser(s.moderatorId, async (ctx) => ({
        active: (await ctx.moderation.getShieldModeStatus(s.broadcasterId)).isActive,
      })),
    ),
  );

  router.put(
    '/shield',
    route(async (s, req) => {
      await s.api.asUser(s.moderatorId, (ctx) =>
        ctx.moderation.updateShieldModeStatus(s.broadcasterId, req.body.active === true),
      );
    }),
  );

  router.get(
    '/chat-settings',
    route(async (s) => {
      const c = await s.api.chat.getSettings(s.broadcasterId);
      return {
        emoteOnly: c.emoteOnlyModeEnabled,
        followerOnly: c.followerOnlyModeEnabled,
        followerOnlyMinutes: c.followerOnlyModeDelay,
        subscriberOnly: c.subscriberOnlyModeEnabled,
        slow: c.slowModeEnabled,
        slowSeconds: c.slowModeDelay,
        uniqueChat: c.uniqueChatModeEnabled,
      };
    }),
  );

  router.patch(
    '/chat-settings',
    route(async (s, req) => {
      const c = req.body;
      await s.api.asUser(s.moderatorId, (ctx) =>
        ctx.chat.updateSettings(s.broadcasterId, {
          emoteOnlyModeEnabled: c.emoteOnly,
          followerOnlyModeEnabled: c.followerOnly,
          followerOnlyModeDelay: c.followerOnly ? (c.followerOnlyMinutes ?? 0) : undefined,
          subscriberOnlyModeEnabled: c.subscriberOnly,
          slowModeEnabled: c.slow,
          slowModeDelay: c.slow ? (c.slowSeconds ?? 30) : undefined,
          uniqueChatModeEnabled: c.uniqueChat,
        }),
      );
    }),
  );

  router.post(
    '/ban',
    route(async (s, req) => {
      const userId = String(req.body.userId);
      const reason = req.body.reason ? String(req.body.reason) : undefined;
      const seconds = Number(req.body.durationSeconds);
      if (seconds > 0) {
        await api.timeoutUser(s.api, s.broadcasterId, s.moderatorId, userId, seconds, reason);
      } else {
        await api.banUser(s.api, s.broadcasterId, s.moderatorId, userId, reason);
      }
    }),
  );

  router.delete(
    '/ban/:userId',
    route(async (s, req) => {
      await api.unbanUser(s.api, s.broadcasterId, s.moderatorId, String(req.params.userId));
    }),
  );

  router.get(
    '/vips/:userId',
    route(async (s, req) => ({
      vip: await s.api.channels.checkVipForUser(s.broadcasterId, req.params.userId),
    })),
  );

  router.post(
    '/vips',
    route(async (s, req) => {
      await s.api.channels.addVip(s.broadcasterId, String(req.body.userId));
    }),
  );

  router.delete(
    '/vips/:userId',
    route(async (s, req) => {
      await s.api.channels.removeVip(s.broadcasterId, req.params.userId);
    }),
  );

  router.post(
    '/redemptions',
    route(async (s, req) => {
      await api.updateRedemptionStatus(
        s.api,
        s.broadcasterId,
        String(req.body.rewardId),
        String(req.body.redemptionId),
        req.body.status === 'fulfilled' ? 'FULFILLED' : 'CANCELED',
      );
    }),
  );

  return router;
}
