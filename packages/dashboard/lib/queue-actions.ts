'use server';

import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { core } from '@/lib/core';

const PATH_QUEUE = '/queue';

// Gated the same as automod (mod-relevant content management) rather than raffles' own
// requireRole('editor') — a mod running the stream day-to-day is exactly who needs to pop/remove
// people from a live game queue, and D4's own spec calls this out as owner/editor/mod content.
export async function removeFromQueueAction(username: string) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await core.post('/queue/remove', { username });
  revalidatePath(PATH_QUEUE);
}

export async function clearQueueAction() {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await core.post('/queue/clear');
  revalidatePath(PATH_QUEUE);
}

export async function popNextAction() {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await core.post('/queue/next');
  revalidatePath(PATH_QUEUE);
}

export async function updateMaxSizeAction(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const maxSize = Number(formData.get('maxSize'));
  if (!Number.isFinite(maxSize) || maxSize <= 0) {
    throw new Error('Max size must be a positive number.');
  }
  await core.post('/queue/config', { maxSize: Math.floor(maxSize) });
  revalidatePath(PATH_QUEUE);
}
