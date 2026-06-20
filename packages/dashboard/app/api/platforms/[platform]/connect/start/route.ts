import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { resolveOrigin } from '@/lib/origin';
import {
  type AccountRole,
  buildConnectAuthorizeUrl,
  type ConnectPlatform,
} from '@/lib/platforms/connect';

export async function GET(req: Request, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  const url = new URL(req.url);
  const role = (url.searchParams.get('role') ?? 'streamer') as AccountRole;
  const origin = resolveOrigin(req);
  const redirectUri = `${origin}/api/platforms/${platform}/connect/callback`;
  const state = randomUUID();

  try {
    const authorizeUrl = await buildConnectAuthorizeUrl(
      platform as ConnectPlatform,
      role,
      redirectUri,
      state,
    );
    const jar = await cookies();
    jar.set('platform_connect_state', state, { httpOnly: true, maxAge: 300, path: '/' });
    jar.set('platform_connect_role', role, { httpOnly: true, maxAge: 300, path: '/' });
    return NextResponse.redirect(authorizeUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not start authorization';
    return NextResponse.redirect(`${origin}/platforms?error=${encodeURIComponent(message)}`);
  }
}
