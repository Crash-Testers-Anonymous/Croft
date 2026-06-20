import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { buildKeycloakAuthorizeUrl, keycloakEnabled } from '@/lib/auth/keycloak';
import { buildLoginAuthorizeUrl, type LoginProvider } from '@/lib/auth/platform-oauth-login';
import { resolveOrigin } from '@/lib/origin';

function redirectUriFor(req: Request, provider: string) {
  return `${resolveOrigin(req)}/api/auth/${provider}/callback`;
}

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const state = randomUUID();
  const jar = await cookies();
  const redirectUri = redirectUriFor(req, provider);

  try {
    if (provider === 'twitch' || provider === 'youtube') {
      const url = await buildLoginAuthorizeUrl(provider as LoginProvider, redirectUri, state);
      jar.set('oauth_state', state, { httpOnly: true, maxAge: 300, path: '/' });
      return NextResponse.redirect(url);
    }
    if (provider === 'keycloak') {
      if (!keycloakEnabled()) throw new Error('Keycloak OIDC is not configured');
      const { url, codeVerifier } = await buildKeycloakAuthorizeUrl(redirectUri, state);
      jar.set('oauth_state', state, { httpOnly: true, maxAge: 300, path: '/' });
      jar.set('oauth_pkce_verifier', codeVerifier, { httpOnly: true, maxAge: 300, path: '/' });
      return NextResponse.redirect(url);
    }
    return NextResponse.json({ error: `Unknown provider ${provider}` }, { status: 404 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OAuth start failed';
    return NextResponse.redirect(
      `${resolveOrigin(req)}/login?error=${encodeURIComponent(message)}`,
    );
  }
}
