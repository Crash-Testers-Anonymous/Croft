'use server';

import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { db } from '@/lib/db';

async function upsertAccount(
  platform: string,
  role: 'streamer' | 'bot',
  values: Partial<typeof schema.platformAccounts.$inferInsert>,
) {
  const [existing] = await db()
    .select({ id: schema.platformAccounts.id })
    .from(schema.platformAccounts)
    .where(
      and(eq(schema.platformAccounts.platform, platform), eq(schema.platformAccounts.role, role)),
    );

  if (existing) {
    await db()
      .update(schema.platformAccounts)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(schema.platformAccounts.id, existing.id));
  } else {
    await db()
      .insert(schema.platformAccounts)
      .values({ platform, role, ...values });
  }
}

export async function saveOAuthApp(
  platform: 'twitch' | 'youtube' | 'kick',
  role: 'streamer' | 'bot',
  formData: FormData,
) {
  await requireRole('editor');
  const clientId = String(formData.get('clientId') ?? '').trim();
  const clientSecret = String(formData.get('clientSecret') ?? '').trim();
  const botUsername = formData.get('botUsername') ? String(formData.get('botUsername')) : undefined;
  if (!clientId || !clientSecret) throw new Error('Client ID and secret are required');

  await upsertAccount(platform, role, {
    oauthClientId: encryptSecret(clientId),
    oauthClientSecret: encryptSecret(clientSecret),
    ...(botUsername ? { username: botUsername } : {}),
  });
  revalidatePath('/platforms');
}

export async function saveTikTokAccount(formData: FormData) {
  await requireRole('editor');
  const username = String(formData.get('username') ?? '').trim();
  const sessionId = String(formData.get('sessionId') ?? '').trim();
  if (!username) throw new Error('Username is required');

  await upsertAccount('tiktok', 'streamer', {
    username,
    accessToken: sessionId ? encryptSecret(sessionId) : null,
    connectedAt: new Date(),
  });
  revalidatePath('/platforms');
}

export async function disconnectAccount(platform: string, role: 'streamer' | 'bot') {
  await requireRole('editor');
  await db()
    .update(schema.platformAccounts)
    .set({ accessToken: null, refreshToken: null, connectedAt: null, updatedAt: new Date() })
    .where(
      and(eq(schema.platformAccounts.platform, platform), eq(schema.platformAccounts.role, role)),
    );
  revalidatePath('/platforms');
}

/**
 * Pauses/resumes a connected account without touching its stored tokens — every connector's
 * account-loading query filters on `enabled` (see e.g. packages/twitch/src/auth.ts's loadRow),
 * so a disabled account is treated exactly like "not connected" and needs no re-auth to resume.
 */
export async function setAccountEnabled(id: number, enabled: boolean) {
  await requireRole('editor');
  await db()
    .update(schema.platformAccounts)
    .set({ enabled, updatedAt: new Date() })
    .where(eq(schema.platformAccounts.id, id));
  revalidatePath('/platforms');
}
