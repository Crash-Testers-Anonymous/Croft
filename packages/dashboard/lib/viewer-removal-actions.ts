'use server';

import { revalidatePath } from 'next/cache';
import type { FormResult } from '@/components/ResultForm';
import { requireExactRoles } from '@/lib/authz';
import { core } from '@/lib/core';

export interface RemovedViewer {
  platform: string;
  userId: string;
  username: string;
}

export async function removeViewer(viewer: RemovedViewer): Promise<FormResult> {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const { platform, userId, username } = viewer;
  await core.post('/viewers/remove', { platform, userId, username });
  for (const page of ['/', '/chatlog', '/catch', '/drop', '/avatars']) revalidatePath(page);
  return {
    ok: true,
    message: 'Removed. To undo it: Hidden viewers, at the bottom of the Avatars page.',
  };
}
