import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { completeKeycloakCallback, findOrLinkKeycloakUser } from '@/lib/auth/keycloak';
import {
  completeLoginCallback,
  findOrLinkUserByIdentity,
  type LoginProvider,
} from '@/lib/auth/platform-oauth-login';
import { resolveOrigin } from '@/lib/origin';
import { getSession } from '@/lib/session';

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const url = new URL(req.url);
  const origin = resolveOrigin(req);
  const jar = await cookies();
  const expectedState = jar.get('oauth_state')?.value;
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');

  jar.delete('oauth_state');
  jar.delete('oauth_pkce_verifier');

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent('OAuth state mismatch — try again.')}`,
    );
  }

  try {
    const redirectUri = `${origin}/api/auth/${provider}/callback`;
    let user: { id: number; username: string };

    if (provider === 'twitch' || provider === 'youtube') {
      const identity = await completeLoginCallback(provider as LoginProvider, code, redirectUri);
      user = await findOrLinkUserByIdentity(provider as LoginProvider, identity);
    } else if (provider === 'keycloak') {
      const codeVerifier = jar.get('oauth_pkce_verifier')?.value;
      if (!codeVerifier) throw new Error('Missing PKCE verifier — try again.');
      const identity = await completeKeycloakCallback(url, codeVerifier, state);
      user = await findOrLinkKeycloakUser(identity);
    } else {
      throw new Error(`Unknown provider ${provider}`);
    }

    const session = await getSession();
    session.userId = user.id;
    session.username = user.username;
    await session.save();
    return NextResponse.redirect(`${origin}/`);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sign-in failed';
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(message)}`);
  }
}
