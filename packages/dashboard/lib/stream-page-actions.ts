'use server';

import { schema } from '@streamtool/db';
import { sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { CoreApiError, core } from '@/lib/core';
import { db } from '@/lib/db';
import { parseTitleForm, parseYoutubeSettings } from '@/lib/stream-page';

const PATH = '/stream';
const SETTINGS_ROW = 'dashboard-settings';

async function send(path: string, body?: unknown) {
  try {
    await core.post(path, body);
  } catch (err) {
    if (err instanceof CoreApiError) throw new Error(err.message);
    throw err;
  }
  revalidatePath(PATH);
}

export async function setTitleEverywhere(formData: FormData) {
  await requireRole('editor');
  await send('/stream/title', parseTitleForm(formData));
}

export async function refreshYoutubeBroadcasts() {
  await requireRole('editor');
  await send('/stream/youtube/refresh');
}

export async function saveStreamSettings(formData: FormData) {
  await requireRole('editor');
  // Only these keys are written: another service may be changing the rest of the row.
  const config = parseYoutubeSettings(formData);
  await db()
    .insert(schema.integrations)
    .values({ name: SETTINGS_ROW, enabled: true, config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: {
        config: sql`coalesce(${schema.integrations.config}, '{}'::jsonb) || ${JSON.stringify(config)}::jsonb`,
        updatedAt: new Date(),
      },
    });
  revalidatePath(PATH);
}
