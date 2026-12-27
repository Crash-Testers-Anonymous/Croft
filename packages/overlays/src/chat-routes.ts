/**
 * What the chat-fed overlays load when they (re)connect: the message on screen, own badges, the
 * pixel canvas and viewers' pronouns. Core writes these tables; this only reads. All of it carries
 * viewer names or text, so it needs the overlays token (unlike the public overlay settings).
 */
import {
  chatBadgeGrants,
  chatBadges,
  type Database,
  highlightState,
  pixelCanvas,
} from '@streamtool/db';
import { asyncHandler, publishCommand, toyObsKey } from '@streamtool/shared';
import { and, eq, lt } from 'drizzle-orm';
import type { Express, RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import { getSettings } from './settings.js';

export function registerChatRoutes(
  app: Express,
  db: Database,
  requireToken: RequestHandler,
  lookupPronouns: (login: string) => Promise<string | null>,
  redis: Redis,
): void {
  // The overlay only names a toy; what OBS is asked to do was stored by core.
  app.post(
    '/overlays/screen-toys/started',
    requireToken,
    asyncHandler(async (req, res) => {
      const id = String(req.body?.id ?? '');
      // GETDEL: with the overlay open twice, OBS is still asked once.
      const stored = /^[0-9a-f-]{36}$/.test(id) ? await redis.getdel(toyObsKey(id)) : null;
      if (stored) {
        await publishCommand(redis, {
          target: 'integrations',
          type: 'obs.command',
          payload: JSON.parse(stored),
        });
      }
      res.json({ ok: true });
    }),
  );

  app.get(
    '/overlays/highlight/snapshot',
    requireToken,
    asyncHandler(async (_req, res) => {
      const [row] = await db.select().from(highlightState).where(eq(highlightState.id, 1));
      res.json({
        highlight: row
          ? {
              kind: row.kind,
              platform: row.platform,
              messageId: row.messageId,
              userId: row.userId,
              name: row.displayName,
              text: row.content,
            }
          : null,
      });
    }),
  );

  app.get(
    '/overlays/chat/badges',
    requireToken,
    asyncHandler(async (_req, res) => {
      const grants = await db
        .select({
          platform: chatBadgeGrants.platform,
          username: chatBadgeGrants.username,
          name: chatBadges.name,
          symbol: chatBadges.symbol,
          colour: chatBadges.colour,
          image: chatBadges.image,
        })
        .from(chatBadgeGrants)
        .innerJoin(chatBadges, eq(chatBadgeGrants.badgeId, chatBadges.id));
      res.json({ grants });
    }),
  );

  app.get(
    '/overlays/pixel-canvas/snapshot',
    requireToken,
    asyncHandler(async (_req, res) => {
      const settings = await getSettings(db, 'pixel-canvas');
      const width = Number(settings.width);
      const height = Number(settings.height);
      const pixels = await db
        .select({ x: pixelCanvas.x, y: pixelCanvas.y, colour: pixelCanvas.colour })
        .from(pixelCanvas)
        .where(and(lt(pixelCanvas.x, width), lt(pixelCanvas.y, height)));
      res.json({ width, height, pixels });
    }),
  );

  app.get(
    '/overlays/pronouns/:login',
    requireToken,
    asyncHandler(async (req, res) => {
      // Off unless a chat box has them on (or its page URL says so): otherwise no outside call.
      const fromUrl = ['1', 'true', 'on'].includes(String(req.query.pronouns));
      const enabled =
        fromUrl ||
        (await getSettings(db, 'chat-box')).pronouns === true ||
        (await getSettings(db, 'chat-box-horizontal')).pronouns === true;
      res.json({ pronouns: enabled ? await lookupPronouns(req.params.login) : null });
    }),
  );
}
