'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { core } from '@/lib/core';

const PATH = '/variables';

export async function setVariable(formData: FormData) {
  await requireRole('editor');
  const scope = String(formData.get('scope') ?? 'global');
  const key = String(formData.get('key') ?? '').trim();
  const userId = String(formData.get('userId') ?? '').trim() || undefined;
  const rawValue = String(formData.get('value') ?? '');
  if (!key) throw new Error('Key is required');

  let value: unknown = rawValue;
  try {
    value = JSON.parse(rawValue);
  } catch {
    // Not valid JSON — store the raw string, which is the common case for simple variables.
  }

  await core.put(`/variables/${scope}/${key}`, { value, userId });
  revalidatePath(PATH);
}

export async function deleteVariable(id: number) {
  await requireRole('editor');
  await core.del(`/variables/${id}`);
  revalidatePath(PATH);
}
