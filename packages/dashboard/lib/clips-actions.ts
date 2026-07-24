'use server';

import { revalidatePath } from 'next/cache';
import { requireExactRoles, requireRole } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';

const PATH = '/clips';

export async function uploadClip(formData: FormData) {
  await requireRole('editor');
  await overlaysApi.postForm('/overlays/clips/uploads', formData);
  revalidatePath(PATH);
}

export async function deleteClip(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await overlaysApi.del(`/overlays/clips/uploads/${id}`);
  revalidatePath(PATH);
}
