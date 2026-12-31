'use server';

import { createHash, randomBytes } from 'node:crypto';
import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import type { FormResult } from '@/components/ResultForm';
import { requireRole } from '@/lib/authz';
import { db } from '@/lib/db';

const NAME = 'heartrate';

/** One line to paste into the Croft Heart app: where this Croft is, and a key. Replaces the old key. */
export async function newHeartRateCode(): Promise<FormResult> {
  await requireRole('editor');
  const key = randomBytes(32).toString('base64url');
  const config = { keyHash: createHash('sha256').update(key).digest('hex') };
  await db()
    .insert(schema.integrations)
    .values({ name: NAME, enabled: true, config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { enabled: true, config, updatedAt: new Date() },
    });
  revalidatePath('/integrations');
  const host = (await headers()).get('host') ?? 'localhost:3000';
  const base = process.env.DASHBOARD_PUBLIC_URL?.trim().replace(/\/+$/, '') || `http://${host}`;
  return {
    ok: true,
    message: 'Paste this into the app. It is not shown again, and works in about 15 seconds.',
    secret: `${base}#${key}`,
  };
}

export async function removeHeartRateApp(): Promise<FormResult> {
  await requireRole('editor');
  await db()
    .update(schema.integrations)
    .set({ enabled: false, config: {}, updatedAt: new Date() })
    .where(eq(schema.integrations.name, NAME));
  revalidatePath('/integrations');
  return { ok: true, message: 'Disconnected. The old code no longer works.' };
}
