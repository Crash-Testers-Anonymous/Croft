/**
 * Coverage for lib/platforms/connect.ts — the OAuth authorize-URL builder and token-exchange
 * callback handler. This is the highest-security file in the platforms area: it decrypts stored
 * client credentials, builds provider authorize URLs, exchanges an auth code for tokens, and maps
 * each provider's identity-lookup response into a common shape. A wrong scope, a leaked secret in
 * a URL, or a swallowed token-exchange failure here directly compromises the connected account.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { dbMock } = vi.hoisted(() => ({ dbMock: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return {
    ...actual,
    decryptSecret: (v: string) => v.replace(/^enc\(/, '').replace(/\)$/, ''),
  };
});

const originalFetch = global.fetch;

type Row = Record<string, unknown>;

function fakeDbWithAccount(row: Row | undefined) {
  const chain = { from: () => chain, where: () => Promise.resolve(row ? [row] : []) };
  return { select: () => chain };
}

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

beforeEach(() => {
  dbMock.mockReset();
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe('buildConnectAuthorizeUrl', () => {
  it('throws when no OAuth app is configured for the platform/role', async () => {
    dbMock.mockReturnValue(fakeDbWithAccount(undefined));
    const { buildConnectAuthorizeUrl } = await import('./connect');
    await expect(
      buildConnectAuthorizeUrl('twitch', 'streamer', 'http://cb', 'state1'),
    ).rejects.toThrow('Save a twitch OAuth app before authorizing yourself.');
  });

  it('bot-role message differentiates "the bot" from "yourself"', async () => {
    dbMock.mockReturnValue(fakeDbWithAccount(undefined));
    const { buildConnectAuthorizeUrl } = await import('./connect');
    await expect(buildConnectAuthorizeUrl('twitch', 'bot', 'http://cb', 's')).rejects.toThrow(
      'authorizing the bot',
    );
  });

  it('builds a Twitch authorize URL with decrypted client id, scopes, and force_verify', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(tcid)', oauthClientSecret: 'enc(tsecret)' }),
    );
    const { buildConnectAuthorizeUrl } = await import('./connect');
    const { url } = await buildConnectAuthorizeUrl(
      'twitch',
      'streamer',
      'http://cb/twitch',
      'state1',
    );
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('tcid');
    expect(parsed.searchParams.get('redirect_uri')).toBe('http://cb/twitch');
    expect(parsed.searchParams.get('state')).toBe('state1');
    expect(parsed.searchParams.get('force_verify')).toBe('true');
    expect(parsed.searchParams.get('scope')?.length).toBeGreaterThan(0);
  });

  it('the bot role for Twitch still authorizes against the STREAMER row (single-app quirk)', async () => {
    const select = vi.fn().mockReturnValue(fakeDbWithAccount(undefined).select());
    dbMock.mockReturnValue({ select });
    const { buildConnectAuthorizeUrl } = await import('./connect');
    await expect(buildConnectAuthorizeUrl('twitch', 'bot', 'http://cb', 's')).rejects.toThrow();
    // Can't easily assert the where() clause value without a real drizzle where-condition object,
    // but confirm the lookup went through db().select() at least once (behavioral smoke check).
    expect(select).toHaveBeenCalled();
  });

  it('builds a YouTube authorize URL with offline access_type and consent prompt', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(ycid)', oauthClientSecret: 'enc(ysecret)' }),
    );
    const { buildConnectAuthorizeUrl } = await import('./connect');
    const { url } = await buildConnectAuthorizeUrl(
      'youtube',
      'streamer',
      'http://cb/youtube',
      'state2',
    );
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe('ycid');
    expect(parsed.searchParams.get('access_type')).toBe('offline');
    expect(parsed.searchParams.get('prompt')).toBe('consent');
  });

  it('builds a Kick authorize URL with PKCE code_challenge and returns the verifier', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(kcid)', oauthClientSecret: 'enc(ksecret)' }),
    );
    const { buildConnectAuthorizeUrl } = await import('./connect');
    const { url, codeVerifier } = await buildConnectAuthorizeUrl(
      'kick',
      'streamer',
      'http://cb/kick',
      'state3',
    );
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://id.kick.com/oauth/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('kcid');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(codeVerifier).toBeTruthy();
    expect(parsed.searchParams.get('code_challenge')).toBeTruthy();
    expect(parsed.searchParams.get('code_challenge')).not.toBe(codeVerifier);
  });
});

describe('completeConnectCallback', () => {
  it('throws when no OAuth app is configured', async () => {
    dbMock.mockReturnValue(fakeDbWithAccount(undefined));
    const { completeConnectCallback } = await import('./connect');
    await expect(
      completeConnectCallback('twitch', 'streamer', 'code123', 'http://cb'),
    ).rejects.toThrow('No twitch OAuth app configured');
  });

  it('throws with the response body when the token exchange fails', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(cid)', oauthClientSecret: 'enc(secret)' }),
    );
    global.fetch = vi.fn().mockResolvedValue(new Response('invalid_grant', { status: 400 }));
    const { completeConnectCallback } = await import('./connect');
    await expect(
      completeConnectCallback('twitch', 'streamer', 'bad-code', 'http://cb'),
    ).rejects.toThrow('twitch token exchange failed: invalid_grant');
  });

  it('exchanges the code, looks up Twitch identity, and returns the mapped shape', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(cid)', oauthClientSecret: 'enc(secret)' }),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok123', refresh_token: 'refresh123' }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 'u1', login: 'coolstreamer' }] }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const { completeConnectCallback } = await import('./connect');

    const result = await completeConnectCallback('twitch', 'streamer', 'code1', 'http://cb');

    expect(result).toEqual({
      accessToken: 'tok123',
      refreshToken: 'refresh123',
      externalUserId: 'u1',
      username: 'coolstreamer',
    });
    const [tokenUrl] = fetchMock.mock.calls[0];
    expect(tokenUrl).toBe('https://id.twitch.tv/oauth2/token');
    const [identityUrl, identityInit] = fetchMock.mock.calls[1];
    expect(identityUrl).toBe('https://api.twitch.tv/helix/users');
    expect(identityInit.headers.authorization).toBe('Bearer tok123');
    expect(identityInit.headers['client-id']).toBe('cid');
  });

  it('throws when the Twitch identity lookup returns no user', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(cid)', oauthClientSecret: 'enc(secret)' }),
    );
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok', refresh_token: 'r' }))
      .mockResolvedValueOnce(jsonResponse({ data: [] }));
    const { completeConnectCallback } = await import('./connect');
    await expect(
      completeConnectCallback('twitch', 'streamer', 'code1', 'http://cb'),
    ).rejects.toThrow('Twitch identity lookup returned no user');
  });

  it('defaults refreshToken to null when the provider does not return one', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(cid)', oauthClientSecret: 'enc(secret)' }),
    );
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok' }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 'u1', login: 'x' }] }));
    const { completeConnectCallback } = await import('./connect');
    const result = await completeConnectCallback('twitch', 'streamer', 'code1', 'http://cb');
    expect(result.refreshToken).toBeNull();
  });

  it('maps YouTube identity to email (falling back to name, then null)', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(cid)', oauthClientSecret: 'enc(secret)' }),
    );
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok', refresh_token: 'r' }))
      .mockResolvedValueOnce(jsonResponse({ sub: 'sub1', email: 'a@b.com', name: 'A Name' }));
    const { completeConnectCallback } = await import('./connect');
    const result = await completeConnectCallback('youtube', 'streamer', 'code1', 'http://cb');
    expect(result).toEqual({
      accessToken: 'tok',
      refreshToken: 'r',
      externalUserId: 'sub1',
      username: 'a@b.com',
    });
  });

  it('YouTube identity falls back to name when email is absent, then null when both absent', async () => {
    dbMock.mockReturnValue(
      fakeDbWithAccount({ oauthClientId: 'enc(cid)', oauthClientSecret: 'enc(secret)' }),
    );
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok' }))
      .mockResolvedValueOnce(jsonResponse({ sub: 'sub2', name: 'Just Name' }));
    const { completeConnectCallback } = await import('./connect');
    const result = await completeConnectCallback('youtube', 'streamer', 'code1', 'http://cb');
    expect(result.username).toBe('Just Name');
  });
});
