'use server';

import { randomBytes } from 'node:crypto';
import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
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
  await requireExactRoles(['owner']);
  const retentionDaysRaw = String(formData.get('retentionDays') ?? '').trim();
  const retentionDays = retentionDaysRaw ? Number(retentionDaysRaw) : undefined;
  const currencyLabel = String(formData.get('currencyLabel') ?? '').trim();
  await upsertConfig({
    chatLoggingEnabled: formData.get('chatLoggingEnabled') === 'on',
    eventLoggingEnabled: formData.get('eventLoggingEnabled') === 'on',
    // Only stored when it's a sane positive number — an empty/invalid field falls back to
    // core's DEFAULT_RETENTION_DAYS (see packages/core/src/scheduler.ts) rather than persisting
    // 0 or NaN and accidentally pruning everything on the next sweep.
    ...(retentionDays !== undefined && Number.isFinite(retentionDays) && retentionDays > 0
      ? { retentionDays }
      : {}),
    // Empty falls back to core's getCurrencyLabel default ('points') the same way — never
    // persist a blank label that'd render as "You have 40 ." in every points.* chat command.
    ...(currencyLabel ? { currencyLabel } : {}),
    ollamaUrl: String(formData.get('ollamaUrl') ?? ''),
    publicApiBaseUrl: String(formData.get('publicApiBaseUrl') ?? ''),
  });
  revalidatePath(PATH);
}

export async function rotatePublicApiToken() {
  await requireExactRoles(['owner']);
  const token = randomBytes(32).toString('base64');
  await upsertConfig({ publicApiServiceToken: encryptSecret(token) });
  revalidatePath(PATH);
  return token;
}
