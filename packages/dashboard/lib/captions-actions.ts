'use server';

import { schema } from '@streamtool/db';
import { normaliseSpeechSettings } from '@streamtool/shared';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { db } from '@/lib/db';

export async function saveSpeechSettings(formData: FormData) {
  await requireRole('editor');
  const settings = normaliseSpeechSettings({
    ...Object.fromEntries(formData),
    autoTranslate: formData.get('autoTranslate') === 'on',
  }) as unknown as Record<string, unknown>;
  await db()
    .insert(schema.speechConfig)
    .values({ id: 1, settings })
    .onConflictDoUpdate({
      target: schema.speechConfig.id,
      set: { settings, updatedAt: new Date() },
    });
  revalidatePath('/captions');
}
