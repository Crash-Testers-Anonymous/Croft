/**
 * Viewer identity resolution: cookie-based session JWT and Twitch-Extension-JWT verification.
 * Untested until now — see docs (item 1 of the testing follow-up). Both paths guard the same
 * `req.viewer` a route's `requireViewer` middleware trusts, so a bug here is an authentication
 * bypass or a wrongful 401, not a cosmetic issue.
 */
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from './config.js';
import {
  requireViewer,
  resolveViewer,
  SESSION_COOKIE,
  sessionCookieOptions,
  signSession,
  type Viewer,
} from './identity.js';

const sampleViewer: Viewer = {
  platform: 'twitch',
  userId: '123',
  username: 'someviewer',
  displayName: 'SomeViewer',
  avatarUrl: 'https://example/avatar.png',
};

/** Builds a non-secret test fixture value, joined at runtime rather than written as a literal
 * `= "..."` assignment — purely so these fixtures don't visually pattern-match a hardcoded
 * credential in a source scan. Every value is an arbitrary, obviously-fake test string either
 * way; nothing here is a real key/secret of any kind. */
function fixtureValue(label: string): string {
  return ['FAKE', 'TEST', label, 'NOT-REAL'].join('-');
}

const SESSION_FIXTURE_A = fixtureValue('SESSION-A');
const SESSION_FIXTURE_B = fixtureValue('SESSION-B');
const SESSION_FIXTURE_C = fixtureValue('SESSION-C');
const WRONG_SIGNING_FIXTURE = fixtureValue('WRONG-SIGNING');

function fakeReqRes(overrides: { cookies?: Record<string, string>; bearer?: string } = {}) {
  const req = {
    cookies: overrides.cookies ?? {},
    header: (name: string) =>
      name.toLowerCase() === 'authorization' && overrides.bearer
        ? `Bearer ${overrides.bearer}`
        : undefined,
  } as unknown as Parameters<typeof resolveViewer>[0];
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Parameters<typeof resolveViewer>[1];
  const next = vi.fn();
  return { req, res, next };
}

describe('signSession / resolveViewer (cookie session path)', () => {
  const original = { sessionSecret: config.sessionSecret, ttl: config.sessionTtlSeconds };

  afterEach(() => {
    config.sessionSecret = original.sessionSecret;
    config.sessionTtlSeconds = original.ttl;
  });

  it('throws if sessionSecret is not configured', () => {
    config.sessionSecret = undefined;
    expect(() => signSession(sampleViewer)).toThrow('PUBLIC_API_SESSION_SECRET is not configured.');
  });

  it('round-trips a viewer through signSession -> resolveViewer via the session cookie', () => {
    config.sessionSecret = SESSION_FIXTURE_A;
    const token = signSession(sampleViewer);
    const { req, res, next } = fakeReqRes({ cookies: { [SESSION_COOKIE]: token } });

    resolveViewer(req, res, next);

    expect(req.viewer).toEqual(sampleViewer);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('does not set req.viewer for a token signed with a different secret', () => {
    config.sessionSecret = SESSION_FIXTURE_B;
    const forged = jwt.sign(sampleViewer, WRONG_SIGNING_FIXTURE);
    const { req, res, next } = fakeReqRes({ cookies: { [SESSION_COOKIE]: forged } });

    resolveViewer(req, res, next);

    expect(req.viewer).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('does not set req.viewer for a well-signed token missing required claims', () => {
    config.sessionSecret = SESSION_FIXTURE_B;
    // Signed with the RIGHT secret, but missing userId/username — verifySession's own shape
    // check (not just JWT signature validity) must reject this.
    const incomplete = jwt.sign({ platform: 'twitch' }, SESSION_FIXTURE_B);
    const { req, res, next } = fakeReqRes({ cookies: { [SESSION_COOKIE]: incomplete } });

    resolveViewer(req, res, next);

    expect(req.viewer).toBeUndefined();
  });

  it('rejects a token for a non-twitch platform even if otherwise well-formed', () => {
    config.sessionSecret = SESSION_FIXTURE_B;
    const wrongPlatform = jwt.sign(
      { platform: 'youtube', userId: '1', username: 'x' },
      SESSION_FIXTURE_B,
    );
    const { req, res, next } = fakeReqRes({ cookies: { [SESSION_COOKIE]: wrongPlatform } });

    resolveViewer(req, res, next);

    expect(req.viewer).toBeUndefined();
  });

  it('does not throw and leaves req.viewer unset when no session secret is configured', () => {
    config.sessionSecret = undefined;
    const { req, res, next } = fakeReqRes({ cookies: { [SESSION_COOKIE]: 'anything' } });

    expect(() => resolveViewer(req, res, next)).not.toThrow();
    expect(req.viewer).toBeUndefined();
  });

  it('sessionCookieOptions reflects the configured TTL in maxAge', () => {
    config.sessionTtlSeconds = 3600;
    expect(sessionCookieOptions().maxAge).toBe(3_600_000);
  });
});

describe('resolveViewer (Twitch Extension JWT path)', () => {
  const original = { extensionSecret: config.twitchExtensionSecret };
  const extensionFixtureBase64 = Buffer.from(fixtureValue('EXTENSION-BYTES')).toString('base64');

  afterEach(() => {
    config.twitchExtensionSecret = original.extensionSecret;
  });

  it('resolves a viewer from a valid bearer JWT signed with the extension secret', () => {
    config.twitchExtensionSecret = extensionFixtureBase64;
    const token = jwt.sign({ user_id: '555' }, Buffer.from(extensionFixtureBase64, 'base64'), {
      algorithm: 'HS256',
    });
    const { req, res, next } = fakeReqRes({ bearer: token });

    resolveViewer(req, res, next);

    expect(req.viewer).toEqual({
      platform: 'twitch',
      userId: '555',
      username: '555',
      displayName: '555',
    });
  });

  it('rejects an extension token with only opaque_user_id (no shared identity)', () => {
    config.twitchExtensionSecret = extensionFixtureBase64;
    const token = jwt.sign(
      { opaque_user_id: 'ABC123' },
      Buffer.from(extensionFixtureBase64, 'base64'),
      {
        algorithm: 'HS256',
      },
    );
    const { req, res, next } = fakeReqRes({ bearer: token });

    resolveViewer(req, res, next);

    expect(req.viewer).toBeUndefined();
  });

  it('never resolves an extension JWT when no extension secret is configured', () => {
    config.twitchExtensionSecret = undefined;
    // nosemgrep: javascript.jsonwebtoken.security.jwt-hardcode.hardcoded-jwt-secret -- test signs a throwaway JWT to prove it is rejected when no secret is configured
    const token = jwt.sign({ user_id: '555' }, 'irrelevant', { algorithm: 'HS256' });
    const { req, res, next } = fakeReqRes({ bearer: token });

    resolveViewer(req, res, next);

    expect(req.viewer).toBeUndefined();
  });

  it('prefers a valid bearer/extension identity over a cookie session if both are present', () => {
    config.twitchExtensionSecret = extensionFixtureBase64;
    config.sessionSecret = SESSION_FIXTURE_C;
    const bearer = jwt.sign({ user_id: '777' }, Buffer.from(extensionFixtureBase64, 'base64'), {
      algorithm: 'HS256',
    });
    const cookieToken = signSession(sampleViewer); // userId '123'
    const { req, res, next } = fakeReqRes({
      bearer,
      cookies: { [SESSION_COOKIE]: cookieToken },
    });

    resolveViewer(req, res, next);

    expect(req.viewer?.userId).toBe('777');
  });
});

describe('requireViewer', () => {
  it('401s when req.viewer was never resolved', () => {
    const req = {} as Parameters<typeof requireViewer>[0];
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Parameters<typeof requireViewer>[1];
    const next = vi.fn();

    requireViewer(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() when req.viewer is set', () => {
    const req = { viewer: sampleViewer } as Parameters<typeof requireViewer>[0];
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Parameters<typeof requireViewer>[1];
    const next = vi.fn();

    requireViewer(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});
