/**
 * Regression: the callback deleted the oauth_pkce_verifier cookie before reading it. Next's
 * cookies() store reflects a delete in later reads, so every OIDC login failed with
 * "Missing PKCE verifier — try again." The fake jar below behaves the same way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const jar = {
  get: (name: string) => (store.has(name) ? { name, value: store.get(name) as string } : undefined),
  set: (name: string, value: string) => store.set(name, value),
  delete: (name: string) => store.delete(name),
};

const { completeOidcCallback, findOrLinkOidcUser, session } = vi.hoisted(() => ({
  completeOidcCallback: vi.fn(),
  findOrLinkOidcUser: vi.fn(),
  session: { save: vi.fn() } as Record<string, unknown>,
}));

vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('@/lib/auth/oidc', () => ({ completeOidcCallback, findOrLinkOidcUser }));
vi.mock('@/lib/auth/platform-oauth-login', () => ({
  completeLoginCallback: vi.fn(),
  findOrLinkUserByIdentity: vi.fn(),
}));
vi.mock('@/lib/origin', () => ({ resolveOrigin: () => 'https://streaming.example' }));
vi.mock('@/lib/session', () => ({ getSession: async () => session }));

describe('GET /api/auth/oidc/callback', () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it('passes the PKCE verifier from the start cookie to the token exchange and logs in', async () => {
    store.set('oauth_state', 'st-1');
    store.set('oauth_pkce_verifier', 'verifier-1');
    completeOidcCallback.mockResolvedValue({ sub: 'kc-sub', username: 'zoe' });
    findOrLinkOidcUser.mockResolvedValue({ id: 7, username: 'zoe' });

    const { GET } = await import('./route');
    const res = await GET(
      new Request('https://streaming.example/api/auth/oidc/callback?code=c-1&state=st-1'),
      { params: Promise.resolve({ provider: 'oidc' }) },
    );

    expect(completeOidcCallback).toHaveBeenCalledWith(expect.any(URL), 'verifier-1', 'st-1');
    expect(res.headers.get('location')).toBe('https://streaming.example/');
    expect(session.userId).toBe(7);
    // Both one-shot cookies are still cleared.
    expect(store.has('oauth_state')).toBe(false);
    expect(store.has('oauth_pkce_verifier')).toBe(false);
  });

  it('hands openid-client the public callback URL, not the proxied request URL', async () => {
    // Behind Traefik the request URL can carry the pod's own address/scheme; openid-client sends
    // currentUrl (minus query) as redirect_uri, which must match the one used at /start exactly.
    store.set('oauth_state', 'st-2');
    store.set('oauth_pkce_verifier', 'verifier-2');
    completeOidcCallback.mockResolvedValue({ sub: 'kc-sub', username: 'zoe' });
    findOrLinkOidcUser.mockResolvedValue({ id: 7, username: 'zoe' });

    const { GET } = await import('./route');
    await GET(new Request('http://0.0.0.0:3000/api/auth/oidc/callback?code=c-2&state=st-2'), {
      params: Promise.resolve({ provider: 'oidc' }),
    });

    const passed = completeOidcCallback.mock.calls[0][0] as URL;
    expect(passed.origin + passed.pathname).toBe(
      'https://streaming.example/api/auth/oidc/callback',
    );
    expect(passed.searchParams.get('code')).toBe('c-2');
    expect(passed.searchParams.get('state')).toBe('st-2');
  });
});
