'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { type FormField, parseSettingsForm } from '@/lib/overlay-settings-form';
import { overlaysApi } from '@/lib/overlays';

export async function saveOverlaySettings(overlay: string, formData: FormData) {
  await requireRole('editor');
  const all =
    await overlaysApi.get<{ overlay: string; schema: FormField[] }[]>('/overlays/settings');
  const entry = all.find((e) => e.overlay === overlay);
  if (!entry) throw new Error('This overlay has no settings.');
  await overlaysApi.post(
    `/overlays/settings/${entry.overlay}`,
    parseSettingsForm(entry.schema, formData),
  );
  revalidatePath('/overlays');
  revalidatePath('/look');
}

export async function uploadOverlayAsset(formData: FormData) {
  await requireRole('editor');
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) throw new Error('Choose a file.');
  const upload = new FormData();
  upload.append('file', file, file.name);
  await overlaysApi.postForm('/overlays/assets', upload);
  revalidatePath('/overlays');
  revalidatePath('/look');
}

export async function deleteOverlayAsset(id: number) {
  await requireRole('editor');
  await overlaysApi.del(`/overlays/assets/${Number(id)}`);
  revalidatePath('/overlays');
  revalidatePath('/look');
}
