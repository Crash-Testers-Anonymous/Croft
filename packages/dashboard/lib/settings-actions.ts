'use server';

import { randomBytes } from 'node:crypto';
import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db';

const PATH = '/settings';
const ROW_NAME = 'dashboard-settings';

async function getRow() {
  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, ROW_NAME));
  return row;
}

async function upsertConfig(patch: Record<string, unknown>) {
  const row = await getRow();
  if (row) {
    await db()
      .update(schema.integrations)
      .set({ config: { ...row.config, ...patch }, updatedAt: new Date() })
      .where(eq(schema.integrations.id, row.id));
  } else {
    await db().insert(schema.integrations).values({ name: ROW_NAME, enabled: true, config: patch });
  }
}

export async function saveGeneralSettings(formData: FormData) {
  await upsertConfig({
    chatLoggingEnabled: formData.get('chatLoggingEnabled') === 'on',
    ollamaUrl: String(formData.get('ollamaUrl') ?? ''),
    publicApiBaseUrl: String(formData.get('publicApiBaseUrl') ?? ''),
  });
  revalidatePath(PATH);
}

export async function rotatePublicApiToken() {
  const token = randomBytes(32).toString('base64');
  await upsertConfig({ publicApiServiceToken: encryptSecret(token) });
  revalidatePath(PATH);
  return token;
}
