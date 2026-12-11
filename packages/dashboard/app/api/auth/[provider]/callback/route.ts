import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { completeOidcCallback, findOrLinkOidcUser } from '@/lib/auth/oidc';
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
  // Read both one-shot cookies before deleting them: Next's cookie store reflects a delete in
  // later reads, so reading the verifier after the delete always got undefined.
  const expectedState = jar.get('oauth_state')?.value;
  const codeVerifier = jar.get('oauth_pkce_verifier')?.value;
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
    } else if (provider === 'oidc') {
      if (!codeVerifier) throw new Error('Missing PKCE verifier — try again.');
      // openid-client sends this URL (minus query) as the token request's redirect_uri, which must
      // equal the one /start used. Behind a proxy req.url can carry the pod's own origin, so build
      // it from the resolved public origin, the same way /start does.
      const identity = await completeOidcCallback(
        new URL(`${redirectUri}${url.search}`),
        codeVerifier,
        state,
      );
      user = await findOrLinkOidcUser(identity);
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
