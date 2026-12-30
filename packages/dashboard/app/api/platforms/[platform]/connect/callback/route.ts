import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/authz';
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
  const codeVerifier = jar.get('platform_connect_pkce_verifier')?.value;
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');

  jar.delete('platform_connect_state');
  jar.delete('platform_connect_role');
  jar.delete('platform_connect_pkce_verifier');

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(
      `${origin}/platforms?error=${encodeURIComponent('OAuth state mismatch — try connecting again.')}`,
    );
  }

  try {
    // M13 in the engineering review — see connect/start/route.ts's own comment for the full
    // rationale; this route is the second half of the same OAuth round-trip and writes to the
    // same table, so it needs the identical gate. The browser completing this redirect still
    // carries the dashboard's own session cookie (same-browser round trip to the OAuth
    // provider and back), so requireRole works here exactly as it would on a normal request.
    const user = await requireRole('editor');
    const redirectUri = `${origin}/api/platforms/${platform}/connect/callback`;
    const identity = await completeConnectCallback(
      platform as ConnectPlatform,
      role,
      code,
      redirectUri,
      codeVerifier,
    );

    // Signing in with this Twitch account opens the owner account (findOrLinkUserByIdentity), so an
    // editor may only reconnect the one that is there.
    if (platform === 'twitch' && role === 'streamer' && user.role !== 'owner') {
      const [connected] = await db()
        .select({ externalUserId: schema.platformAccounts.externalUserId })
        .from(schema.platformAccounts)
        .where(
          and(
            eq(schema.platformAccounts.platform, 'twitch'),
            eq(schema.platformAccounts.role, 'streamer'),
          ),
        );
      if (connected?.externalUserId !== identity.externalUserId) {
        throw new Error('Only the owner can connect a different Twitch account.');
      }
    }

    const values = {
      accessToken: encryptSecret(identity.accessToken),
      refreshToken: identity.refreshToken ? encryptSecret(identity.refreshToken) : undefined,
      externalUserId: identity.externalUserId,
      username: identity.username,
      grantedScopes: identity.grantedScopes,
      connectedAt: new Date(),
      updatedAt: new Date(),
    };
    // The Twitch bot has no app form of its own, so its first authorization creates the row.
    await db()
      .insert(schema.platformAccounts)
      .values({ platform, role, ...values })
      .onConflictDoUpdate({
        target: [schema.platformAccounts.platform, schema.platformAccounts.role],
        set: values,
      });

    return NextResponse.redirect(`${origin}/platforms`);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Authorization failed';
    return NextResponse.redirect(`${origin}/platforms?error=${encodeURIComponent(message)}`);
  }
}
