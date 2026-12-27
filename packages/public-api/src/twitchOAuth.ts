/**
 * Viewer-side "Login with Twitch" — a separate, identity-only-scoped Twitch Developer app from
 * the streamer's broadcaster app (packages/twitch). No channel permissions requested, and the
 * viewer's Twitch access token is used exactly once (to read their own user object) and then
 * discarded — this service never persists a viewer's Twitch token, only the resulting identity
 * signed into our own session cookie.
 */
import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from './config.js';
import { SESSION_COOKIE, sessionCookieOptions, signSession, type Viewer } from './identity.js';

const STATE_COOKIE = 'streamtool_oauth_state';
const AUTHORIZE_URL = 'https://id.twitch.tv/oauth2/authorize';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const USERS_URL = 'https://api.twitch.tv/helix/users';

function isViewerOAuthConfigured(): boolean {
  return Boolean(
    config.twitchViewerClientId &&
      config.twitchViewerClientSecret &&
      config.twitchViewerRedirectUri,
  );
}

function safeRedirectTarget(raw: string | undefined): string {
  if (!raw) return '/';
  if (raw === '/effects/menu') return raw; // this service's own page (gameEffects.ts)
  try {
    const url = new URL(raw, config.publicOrigins[0] ?? 'http://localhost');
    const allowed = config.publicOrigins.length === 0 || config.publicOrigins.includes(url.origin);
    return allowed ? url.toString() : '/';
  } catch {
    return '/';
  }
}

export function twitchLogin(req: Request, res: Response): void {
  if (!isViewerOAuthConfigured()) {
    res.status(503).json({ error: 'Viewer login is not configured on this deployment.' });
    return;
  }
  const csrf = randomBytes(16).toString('hex');
  const redirect = safeRedirectTarget(req.query.redirect as string | undefined);
  res.cookie(STATE_COOKIE, JSON.stringify({ csrf, redirect }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 10 * 60 * 1000,
    path: '/auth/twitch',
  });

  const params = new URLSearchParams({
    client_id: config.twitchViewerClientId as string,
    redirect_uri: config.twitchViewerRedirectUri as string,
    response_type: 'code',
    // Identity-only: no scopes requested beyond the default "who is this user" read.
    scope: '',
    state: csrf,
  });
  res.redirect(`${AUTHORIZE_URL}?${params.toString()}`);
}

export async function twitchCallback(req: Request, res: Response): Promise<void> {
  if (!isViewerOAuthConfigured()) {
    res.status(503).json({ error: 'Viewer login is not configured on this deployment.' });
    return;
  }
  const rawState = req.cookies?.[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE, { path: '/auth/twitch' });

  const { code, state, error: oauthError } = req.query as Record<string, string | undefined>;
  if (oauthError) {
    res.status(400).json({ error: `Twitch declined the request: ${oauthError}` });
    return;
  }

  let parsedState: { csrf: string; redirect: string } | null = null;
  try {
    parsedState = rawState ? JSON.parse(rawState) : null;
  } catch {
    parsedState = null;
  }
  if (!code || !state || !parsedState || parsedState.csrf !== state) {
    res.status(400).json({ error: 'Invalid or expired OAuth state.' });
    return;
  }

  const tokenRes = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.twitchViewerClientId as string,
      client_secret: config.twitchViewerClientSecret as string,
      code,
      grant_type: 'authorization_code',
      redirect_uri: config.twitchViewerRedirectUri as string,
    }),
  });
  if (!tokenRes.ok) {
    res.status(502).json({ error: 'Twitch token exchange failed.' });
    return;
  }
  const { access_token: accessToken } = (await tokenRes.json()) as { access_token: string };

  const userRes = await fetch(USERS_URL, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      'client-id': config.twitchViewerClientId as string,
    },
  });
  if (!userRes.ok) {
    res.status(502).json({ error: 'Failed to fetch viewer identity from Twitch.' });
    return;
  }
  const { data } = (await userRes.json()) as {
    data: Array<{ id: string; login: string; display_name: string; profile_image_url: string }>;
  };
  const twitchUser = data[0];
  if (!twitchUser) {
    res.status(502).json({ error: 'Twitch returned no user for this token.' });
    return;
  }

  const viewer: Viewer = {
    platform: 'twitch',
    userId: twitchUser.id,
    username: twitchUser.login,
    displayName: twitchUser.display_name,
    avatarUrl: twitchUser.profile_image_url,
  };
  res.cookie(SESSION_COOKIE, signSession(viewer), sessionCookieOptions());
  res.redirect(parsedState.redirect);
}

export function logout(_req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
}
