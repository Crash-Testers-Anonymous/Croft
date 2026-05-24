/**
 * Viewer identity — deliberately two verification paths behind one shape, per Phase 14: today
 * only the OAuth session path is reachable (there's no Extension yet), but a Twitch Extension
 * hands its iframe a signed JWT identifying the viewer instead of a cookie, so the
 * requireViewer() middleware already accepts either without the route handlers knowing which one
 * was used.
 */
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.js';

export interface Viewer {
  platform: 'twitch';
  userId: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    viewer?: Viewer;
  }
}

const SESSION_COOKIE = 'streamtool_viewer';

export function signSession(viewer: Viewer): string {
  if (!config.sessionSecret) throw new Error('PUBLIC_API_SESSION_SECRET is not configured.');
  return jwt.sign(viewer, config.sessionSecret, { expiresIn: config.sessionTtlSeconds });
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    maxAge: config.sessionTtlSeconds * 1000,
    path: '/',
  };
}

export { SESSION_COOKIE };

function verifySession(token: string): Viewer | null {
  if (!config.sessionSecret) return null;
  try {
    const decoded = jwt.verify(token, config.sessionSecret);
    if (typeof decoded !== 'object' || !decoded) return null;
    const { platform, userId, username, displayName, avatarUrl } = decoded as Record<
      string,
      unknown
    >;
    if (platform !== 'twitch' || typeof userId !== 'string' || typeof username !== 'string') {
      return null;
    }
    return {
      platform,
      userId,
      username,
      displayName: typeof displayName === 'string' ? displayName : username,
      avatarUrl: typeof avatarUrl === 'string' ? avatarUrl : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * A Twitch Extension JWT is HS256-signed with the Extension's own base64 secret (set via
 * TWITCH_EXTENSION_SECRET once an Extension exists). Only `user_id` is present when the viewer
 * has granted identity sharing; `opaque_user_id` is always present but isn't a stable per-viewer
 * identity we can attach points/history to, so an opaque-only token is rejected here rather than
 * treated as anonymous.
 */
function verifyExtensionJwt(token: string): Viewer | null {
  if (!config.twitchExtensionSecret) return null;
  try {
    const secret = Buffer.from(config.twitchExtensionSecret, 'base64');
    const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (typeof decoded !== 'object' || !decoded) return null;
    const { user_id: userId } = decoded as Record<string, unknown>;
    if (typeof userId !== 'string' || userId.length === 0) return null;
    return { platform: 'twitch', userId, username: userId, displayName: userId };
  } catch {
    return null;
  }
}

function extractBearer(req: Request): string | null {
  const header = req.header('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}

/** Resolves req.viewer from either transport without requiring one. Use requireViewer to enforce. */
export function resolveViewer(req: Request, _res: Response, next: NextFunction): void {
  const bearer = extractBearer(req);
  if (bearer) {
    req.viewer = verifyExtensionJwt(bearer) ?? undefined;
  }
  if (!req.viewer) {
    const cookie = req.cookies?.[SESSION_COOKIE];
    if (typeof cookie === 'string') req.viewer = verifySession(cookie) ?? undefined;
  }
  next();
}

export function requireViewer(req: Request, res: Response, next: NextFunction): void {
  if (!req.viewer) {
    res.status(401).json({ error: 'Sign in with Twitch to use this endpoint.' });
    return;
  }
  next();
}
