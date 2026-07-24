'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';

export async function testFireOverlay(name: string) {
  await requireRole('editor');
  return overlaysApi.post<{ ok: boolean; delivered: number }>(`/overlays/${name}/test`, {});
}

export async function saveTipCupConfig(formData: FormData) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/tip-cup/config', {
    resetPeriod: String(formData.get('resetPeriod') ?? 'session'),
    timezone: String(formData.get('timezone') ?? 'UTC'),
    goalUnits: Number(formData.get('goalUnits') ?? 100),
    unitLabel: String(formData.get('unitLabel') ?? '$'),
    conversionRates: JSON.parse(String(formData.get('conversionRates') || '{}')),
  });
  revalidatePath('/overlays');
}

export async function resetTipCup() {
  await requireRole('editor');
  await overlaysApi.post('/overlays/tip-cup/reset', {});
  revalidatePath('/overlays');
}

export async function saveCreditsConfig(formData: FormData) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/credits/config', {
    topPointsCount: Number(formData.get('topPointsCount') ?? 10),
    topChattersCount: Number(formData.get('topChattersCount') ?? 10),
    recentSupportersCount: Number(formData.get('recentSupportersCount') ?? 15),
    scrollSpeedPxPerSec: Number(formData.get('scrollSpeedPxPerSec') ?? 40),
  });
  revalidatePath('/overlays');
}

const NAME_RE = /^[a-zA-Z0-9_-]+$/;

export async function createOverlayFromHtml(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  if (!NAME_RE.test(name)) {
    throw new Error('Overlay name may only contain letters, numbers, "_", and "-".');
  }
  const html = String(formData.get('html') ?? '').trim();
  if (!html) throw new Error('HTML is required.');
  await overlaysApi.post(`/overlays/user/${name}`, { html });
  revalidatePath('/overlays');
}

export async function uploadOverlayFiles(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  if (!NAME_RE.test(name)) {
    throw new Error('Overlay name may only contain letters, numbers, "_", and "-".');
  }
  // Re-key into a fresh FormData under the field name the overlays service's multer config
  // expects ('files') — the incoming field is named per the Dashboard form's own <input>, kept
  // generic here since Next.js server actions receive the raw submitted FormData verbatim.
  const files = formData.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) throw new Error('Choose at least one file, including an index.html.');
  const upload = new FormData();
  for (const file of files) upload.append('files', file, file.name);
  await overlaysApi.postForm(`/overlays/user/${name}/upload`, upload);
  revalidatePath('/overlays');
}

export async function deleteUserOverlay(name: string) {
  await requireRole('editor');
  await overlaysApi.del(`/overlays/user/${name}`);
  revalidatePath('/overlays');
}
