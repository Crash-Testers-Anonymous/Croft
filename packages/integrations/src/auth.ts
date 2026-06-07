/**
 * Every route in this service except /health, /ready, and the per-integration
 * /webhook receivers (which must stay open to third-party senders like
 * Ko-fi/Patreon — those are authenticated by their own secret/signature
 * instead) requires SERVICE_TOKEN as a bearer token. Without this,
 * anyone who can reach :4004 can rewrite integration config, enumerate host
 * MIDI hardware, or create SSRF-capable http-poll/websocket-client
 * instances — see PR #7 review.
 */
import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const PUBLIC_PATHS = [/^\/health$/, /^\/ready$/, /^\/integrations\/[^/]+\/webhook$/];

export function requireServiceToken(token: string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (PUBLIC_PATHS.some((re) => re.test(req.path))) {
      next();
      return;
    }
    if (!token) {
      // Fail closed: an unset SERVICE_TOKEN must not silently open every
      // config/instance-management route to the whole network.
      res.status(503).json({ error: 'SERVICE_TOKEN is not configured' });
      return;
    }
    const provided = req.header('authorization')?.replace(/^Bearer\s+/i, '');
    const a = Buffer.from(provided ?? '');
    const b = Buffer.from(token);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  };
}
