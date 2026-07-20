'use server';

import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { core } from '@/lib/core';

export async function adjustBalance(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const platform = String(formData.get('platform') ?? '').trim();
  const userId = String(formData.get('userId') ?? '').trim();
  const username = String(formData.get('username') ?? userId).trim();
  const delta = Number(formData.get('delta') ?? 0);
  if (!platform || !userId || !delta)
    throw new Error('Platform, user ID, and a non-zero amount are required');

  await core.post(`/loyalty/${platform}/${userId}/adjust`, { delta, username });
  revalidatePath('/loyalty');
}
