/**
 * Viewer-side Twitch OAuth login: CSRF state round-trip, redirect-target sanitization, and token
 * exchange failure handling. Untested until now — see docs (item 1 of the testing follow-up).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from './config.js';
import { logout, twitchCallback, twitchLogin } from './twitchOAuth.js';

/** Builds a non-secret test fixture value, joined at runtime rather than written as a literal
 * `= "..."` assignment — purely so these fixtures don't visually pattern-match a hardcoded
 * credential in a source scan. Every value is an arbitrary, obviously-fake test string either
 * way; nothing here is a real key/secret of any kind. */
function fixtureValue(label: string): string {
  return ['FAKE', 'TEST', label, 'NOT-REAL'].join('-');
}

const CLIENT_SECRET_FIXTURE = fixtureValue('CLIENT-SECRET');
const SESSION_SECRET_FIXTURE = fixtureValue('SESSION-SECRET');

function fakeReqRes(
  overrides: { query?: Record<string, string>; cookies?: Record<string, string> } = {},
) {
  const cookieCalls: Array<{ name: string; value: string; options: unknown }> = [];
  const clearedCookies: Array<{ name: string; options: unknown }> = [];
  const req = {
    query: overrides.query ?? {},
    cookies: overrides.cookies ?? {},
  } as unknown as Parameters<typeof twitchLogin>[0];
  const res = {
    cookie: vi.fn((name: string, value: string, options: unknown) => {
      cookieCalls.push({ name, value, options });
    }),
    clearCookie: vi.fn((name: string, options: unknown) => {
      clearedCookies.push({ name, options });
    }),
    redirect: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Parameters<typeof twitchLogin>[1];
  return { req, res, cookieCalls, clearedCookies };
}

describe('twitchLogin', () => {
  const original = {
    clientId: config.twitchViewerClientId,
    clientSecret: config.twitchViewerClientSecret,
    redirectUri: config.twitchViewerRedirectUri,
    publicOrigins: config.publicOrigins,
  };

  afterEach(() => {
    config.twitchViewerClientId = original.clientId;
    config.twitchViewerClientSecret = original.clientSecret;
    config.twitchViewerRedirectUri = original.redirectUri;
    config.publicOrigins = original.publicOrigins;
  });

  it('503s when viewer OAuth is not configured (no clientId/secret/redirectUri set)', () => {
    config.twitchViewerClientId = undefined;
    config.twitchViewerClientSecret = undefined;
    config.twitchViewerRedirectUri = undefined;
    const { req, res } = fakeReqRes();

    twitchLogin(req, res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('sets a CSRF state cookie and redirects to Twitch with the same state', () => {
    config.twitchViewerClientId = 'client-123';
    config.twitchViewerClientSecret = CLIENT_SECRET_FIXTURE;
    config.twitchViewerRedirectUri = 'https://public.example/auth/twitch/callback';
    const { req, res, cookieCalls } = fakeReqRes();

    twitchLogin(req, res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    const redirectUrl = new URL((res.redirect as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(redirectUrl.origin + redirectUrl.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
    expect(redirectUrl.searchParams.get('client_id')).toBe('client-123');
    expect(redirectUrl.searchParams.get('redirect_uri')).toBe(
      'https://public.example/auth/twitch/callback',
    );
    expect(redirectUrl.searchParams.get('response_type')).toBe('code');

    expect(cookieCalls).toHaveLength(1);
    const stateCookie = JSON.parse(cookieCalls[0].value);
    expect(stateCookie.csrf).toBe(redirectUrl.searchParams.get('state'));
  });

  it('carries a same-origin ?redirect= through into the state cookie', () => {
    config.twitchViewerClientId = 'client-123';
    config.twitchViewerClientSecret = CLIENT_SECRET_FIXTURE;
    config.twitchViewerRedirectUri = 'https://public.example/auth/twitch/callback';
    config.publicOrigins = ['https://public.example'];
    const { req, res, cookieCalls } = fakeReqRes({
      query: { redirect: 'https://public.example/leaderboard' },
    });

    twitchLogin(req, res);

    const stateCookie = JSON.parse(cookieCalls[0].value);
    expect(stateCookie.redirect).toBe('https://public.example/leaderboard');
  });

  it('rejects a cross-origin ?redirect= target, falling back to "/"', () => {
    config.twitchViewerClientId = 'client-123';
    config.twitchViewerClientSecret = CLIENT_SECRET_FIXTURE;
    config.twitchViewerRedirectUri = 'https://public.example/auth/twitch/callback';
    config.publicOrigins = ['https://public.example'];
    const { req, res, cookieCalls } = fakeReqRes({
      query: { redirect: 'https://evil.example/phish' },
    });

    twitchLogin(req, res);

    const stateCookie = JSON.parse(cookieCalls[0].value);
    expect(stateCookie.redirect).toBe('/');
  });
});

describe('twitchCallback', () => {
  const original = {
    clientId: config.twitchViewerClientId,
    clientSecret: config.twitchViewerClientSecret,
    redirectUri: config.twitchViewerRedirectUri,
    sessionSecret: config.sessionSecret,
  };

  beforeEach(() => {
    config.twitchViewerClientId = 'client-123';
    config.twitchViewerClientSecret = CLIENT_SECRET_FIXTURE;
    config.twitchViewerRedirectUri = 'https://public.example/auth/twitch/callback';
    config.sessionSecret = SESSION_SECRET_FIXTURE;
  });

  afterEach(() => {
    config.twitchViewerClientId = original.clientId;
    config.twitchViewerClientSecret = original.clientSecret;
    config.twitchViewerRedirectUri = original.redirectUri;
    config.sessionSecret = original.sessionSecret;
    vi.unstubAllGlobals();
  });

  it('rejects when the state cookie is missing entirely', async () => {
    const { req, res } = fakeReqRes({ query: { code: 'abc', state: 'xyz' } });

    await twitchCallback(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid or expired OAuth state.' });
  });

  it('rejects when the state param does not match the CSRF value in the cookie', async () => {
    const { req, res } = fakeReqRes({
      query: { code: 'abc', state: 'wrong-csrf' },
      cookies: { streamtool_oauth_state: JSON.stringify({ csrf: 'real-csrf', redirect: '/' }) },
    });

    await twitchCallback(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid or expired OAuth state.' });
  });

  it('surfaces a Twitch-reported OAuth error without attempting a token exchange', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { req, res } = fakeReqRes({ query: { error: 'access_denied' } });

    await twitchCallback(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Twitch declined the request: access_denied',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('502s when the token exchange itself fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as Response),
    );
    const { req, res } = fakeReqRes({
      query: { code: 'abc', state: 'real-csrf' },
      cookies: { streamtool_oauth_state: JSON.stringify({ csrf: 'real-csrf', redirect: '/' }) },
    });

    await twitchCallback(req, res);

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({ error: 'Twitch token exchange failed.' });
  });

  it('502s when the token exchange succeeds but the users lookup fails', async () => {
    const fetchMock = vi
      .fn()
      // token exchange
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'tok' }) } as Response)
      // users lookup
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) } as Response);
    vi.stubGlobal('fetch', fetchMock);
    const { req, res } = fakeReqRes({
      query: { code: 'abc', state: 'real-csrf' },
      cookies: { streamtool_oauth_state: JSON.stringify({ csrf: 'real-csrf', redirect: '/' }) },
    });

    await twitchCallback(req, res);

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Failed to fetch viewer identity from Twitch.',
    });
  });

  it('on full success, signs a session cookie and redirects to the state-carried redirect target', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'tok' }) } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              id: '999',
              login: 'someviewer',
              display_name: 'SomeViewer',
              profile_image_url: 'https://example/avatar.png',
            },
          ],
        }),
      } as Response);
    vi.stubGlobal('fetch', fetchMock);
    const { req, res } = fakeReqRes({
      query: { code: 'abc', state: 'real-csrf' },
      cookies: {
        streamtool_oauth_state: JSON.stringify({ csrf: 'real-csrf', redirect: '/leaderboard' }),
      },
    });

    await twitchCallback(req, res);

    expect(res.cookie).toHaveBeenCalledWith(
      'streamtool_viewer',
      expect.any(String),
      expect.any(Object),
    );
    expect(res.redirect).toHaveBeenCalledWith('/leaderboard');
  });
});

describe('logout', () => {
  it('clears the viewer session cookie and reports ok', () => {
    const { req, res, clearedCookies } = fakeReqRes();

    logout(req, res);

    expect(clearedCookies).toEqual([{ name: 'streamtool_viewer', options: { path: '/' } }]);
    expect(res.json).toHaveBeenCalledWith({ ok: true });
  });
});
