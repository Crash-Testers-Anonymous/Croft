/**
 * What comes in from outside, through the dashboard or another proxy, has to know OVERLAYS_TOKEN.
 * Many addresses here only read and answer the services next to them without it. The link of an
 * overlay carries the token; what its page loads after that is let in by a cookie.
 */
import { createHash } from 'node:crypto';
import { constantTimeEqual } from '@streamtool/shared';
import type { NextFunction, Request, Response } from 'express';
import { OVERLAYS_TOKEN } from './config.js';

const COOKIE = 'croft_overlays';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** The cookie is not the token itself, and a new token ends it. */
const cookieFor = (token: string) =>
  createHash('sha256').update(`croft-overlays:${token}`).digest('hex');

const cookieOf = (req: Request) =>
  (req.get('cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1) ?? '';

/** Players send their own token, which their routes check. */
const hasOwnCheck = (req: Request) =>
  (req.method === 'POST' && req.path.startsWith('/now-playing')) ||
  req.path === '/now-playing/listenbrainz/1/validate-token';

export function outsideNeedsToken(req: Request, res: Response, next: NextFunction): void {
  const outside = req.get('x-croft-outside') ?? req.get('x-forwarded-for');
  if (!OVERLAYS_TOKEN || !outside || hasOwnCheck(req)) {
    next();
    return;
  }
  const given = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? req.query.token;
  if (typeof given === 'string' && constantTimeEqual(given, OVERLAYS_TOKEN)) {
    if (req.query.token !== undefined) {
      res.cookie(COOKIE, cookieFor(OVERLAYS_TOKEN), {
        httpOnly: true,
        sameSite: 'lax',
        secure: req.get('x-forwarded-proto')?.split(',')[0] === 'https',
        maxAge: YEAR_MS,
      });
    }
    next();
    return;
  }
  if (constantTimeEqual(cookieOf(req), cookieFor(OVERLAYS_TOKEN))) {
    next();
    return;
  }
  res
    .status(401)
    .type('text/plain')
    .send('Copy the link of this overlay from the dashboard: it carries a token.');
}
