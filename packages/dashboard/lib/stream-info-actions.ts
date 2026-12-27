'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { CoreApiError, core } from '@/lib/core';

/** Backs the Overview page's "Quick settings" panel — see core's POST /stream/title for which
 * platforms actually get updated (every connected Twitch/YouTube streamer account). */
export async function updateStreamTitle(formData: FormData) {
  await requireRole('editor');
  const title = String(formData.get('title') ?? '').trim();
  if (!title) throw new Error('Title is required.');
  const verticalTitle = String(formData.get('verticalTitle') ?? '').trim();
  try {
    await core.post('/stream/title', { title, ...(verticalTitle ? { verticalTitle } : {}) });
  } catch (err) {
    if (err instanceof CoreApiError) throw new Error(err.message);
    throw err;
  }
  revalidatePath('/');
}
