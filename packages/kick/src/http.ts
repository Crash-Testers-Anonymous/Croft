/**
 * Kick's webhook receiver + /health + /ready. Unlike Twitch (EventSub over WebSocket) or TikTok
 * (a persistent WebCast connection), Kick's documented event-delivery model is Kick calling US —
 * a webhook POST per event, registered once at the app level (see api.ts's
 * subscribeToWebhookEvents doc comment) rather than per-connection. This route is therefore the
 * actual event source for this service, not an internal admin API like every other platform
 * service's http.ts.
 */
import { pingDb } from '@streamtool/db';
import {
  asyncHandler,
  createLogger,
  createReadinessHandler,
  JSON_API_CSP,
  securityHeaders,
} from '@streamtool/shared';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import * as normalize from './normalize.js';
import { isOwnPost } from './own-posts.js';
import { publishEvent } from './redis.js';
import { isDuplicateDelivery, payloadDedupeKey } from './webhook-dedupe.js';
import { extractWebhookHeaders, verifyWebhookSignature } from './webhook-signature.js';

const log = createLogger('kick');

export interface HttpDeps {
  publisher: Redis;
}

export function createHttpApp(deps: HttpDeps): Express {
  const app = express();
  app.use(securityHeaders({ contentSecurityPolicy: JSON_API_CSP }));

  // Signature verification (webhook-signature.ts) needs the raw body bytes, which express.json()
  // otherwise discards after parsing — capture them here so the route below can verify against
  // the exact bytes Kick signed. Matches packages/integrations/src/http.ts's identical pattern.
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.get('/health', (_req, res) => res.json({ service: 'kick', status: 'ok' }));

  // Dependency-aware: fails (503) if Postgres/Redis are unreachable, so k8s stops routing Kick's
  // webhook deliveries to a replica that can't actually process them.
  app.get(
    '/ready',
    createReadinessHandler([
      { name: 'postgres', check: () => pingDb() },
      { name: 'redis', check: () => deps.publisher.ping() },
    ]),
  );

  app.post(
    '/webhook',
    asyncHandler(async (req, res) => {
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
      if (!rawBody) {
        res.status(400).json({ error: 'missing body' });
        return;
      }

      const headers = extractWebhookHeaders({ get: (name) => req.header(name) });
      if (!(await verifyWebhookSignature(rawBody, headers))) {
        res.status(401).json({ error: 'invalid signature' });
        return;
      }

      const dedupeId = headers.messageId ?? payloadDedupeKey(rawBody);
      if (await isDuplicateDelivery(deps.publisher, dedupeId)) {
        res.status(200).json({ ok: true, duplicate: true });
        return;
      }

      // UNVERIFIED: exact event-type strings/header name — see normalize.ts's own header
      // comment. Falls back to a `type` field on the payload itself, in case Kick embeds the
      // event type there instead of (or in addition to) a header — the same defensive-parsing
      // treatment normalize.ts already gives payload field names.
      const eventType = req.header('kick-event-type') ?? String(req.body?.type ?? '');
      const payload = req.body as Record<string, unknown>;

      const draft = ((): ReturnType<typeof normalize.follow> | null => {
        switch (eventType) {
          case 'chat.message.sent':
            return normalize.chatMessage(payload);
          case 'channel.followed':
            return normalize.follow(payload);
          case 'channel.subscription.new':
          case 'channel.subscription.renewal':
            return normalize.subscribe(payload);
          case 'channel.subscription.gifts':
            return normalize.subscribeGift(payload);
          case 'livestream.status.updated':
            return normalize.livestreamStatus(payload);
          case 'moderation.banned':
            return normalize.ban(payload);
          default:
            return null;
        }
      })();

      if (!draft) {
        res.status(202).json({ ignored: true });
        return;
      }

      if (isOwnPost(draft.source.userId, draft.data.text ?? draft.data.rawText)) {
        res.status(200).json({ ok: true, own: true });
        return;
      }

      // Kick's own id for the delivery, so a support is counted once (overlays). A chat message
      // keeps its own id, which is what a deletion names.
      if (headers.messageId) draft.data.messageId ??= headers.messageId;
      await publishEvent(deps.publisher, draft);
      res.status(200).json({ ok: true });
    }),
  );

  // Catches errors forwarded via asyncHandler's `.catch(next)` — without this, an unhandled
  // rejection from the webhook route would terminate the process.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    log.error('http request failed', { error: err });
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal error' });
    }
  });

  return app;
}
