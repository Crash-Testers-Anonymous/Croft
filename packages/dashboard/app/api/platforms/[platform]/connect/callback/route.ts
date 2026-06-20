import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { resolveOrigin } from '@/lib/origin';
import {
  type AccountRole,
  type ConnectPlatform,
  completeConnectCallback,
} from '@/lib/platforms/connect';

export async function GET(req: Request, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  const url = new URL(req.url);
  const origin = resolveOrigin(req);
  const jar = await cookies();
  const expectedState = jar.get('platform_connect_state')?.value;
  const role = (jar.get('platform_connect_role')?.value ?? 'streamer') as AccountRole;
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');

  jar.delete('platform_connect_state');
  jar.delete('platform_connect_role');

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(
      `${origin}/platforms?error=${encodeURIComponent('OAuth state mismatch — try connecting again.')}`,
    );
  }

  try {
    const redirectUri = `${origin}/api/platforms/${platform}/connect/callback`;
    const identity = await completeConnectCallback(
      platform as ConnectPlatform,
      role,
      code,
      redirectUri,
    );

    await db()
      .update(schema.platformAccounts)
      .set({
        accessToken: encryptSecret(identity.accessToken),
        refreshToken: identity.refreshToken ? encryptSecret(identity.refreshToken) : undefined,
        externalUserId: identity.externalUserId,
        username: identity.username,
        connectedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(eq(schema.platformAccounts.platform, platform), eq(schema.platformAccounts.role, role)),
      );

    return NextResponse.redirect(`${origin}/platforms`);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Authorization failed';
    return NextResponse.redirect(`${origin}/platforms?error=${encodeURIComponent(message)}`);
  }
}
