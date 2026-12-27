'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { type FormField, parseSettingsForm } from '@/lib/overlay-settings-form';
import { overlaysApi } from '@/lib/overlays';

export async function saveAlertVariant(id: number | null, eventType: string, formData: FormData) {
  await requireRole('editor');
  const { schema } = await overlaysApi.get<{ schema: FormField[] }>('/overlays/alerts/variants');
  const body = {
    eventType,
    name: String(formData.get('name') ?? ''),
    minAmount: Number(formData.get('minAmount') || 0),
    enabled: formData.get('enabled') !== null,
    config: parseSettingsForm(schema, formData),
  };
  if (id === null) await overlaysApi.post('/overlays/alerts/variants', body);
  else await overlaysApi.put(`/overlays/alerts/variants/${Number(id)}`, body);
  revalidatePath('/alerts');
}

export async function deleteAlertVariant(id: number) {
  await requireRole('editor');
  await overlaysApi.del(`/overlays/alerts/variants/${Number(id)}`);
  revalidatePath('/alerts');
}

export async function testFireAlert(eventType: string, variantId: number | null, amount: number) {
  await requireRole('editor');
  return overlaysApi.post<{ delivered: number }>('/overlays/alerts/test-fire', {
    eventType,
    variantId,
    amount,
  });
}

export async function testEffect(effect: string) {
  await requireRole('editor');
  return overlaysApi.post<{ delivered: number }>('/overlays/emote-fx/test', {
    type: 'fx.start',
    data: { effect },
  });
}

export async function shoutOutNow(formData: FormData) {
  await requireRole('editor');
  return overlaysApi.post<{ queued: boolean; open: boolean }>('/overlays/shoutout/queue', {
    login: String(formData.get('login') ?? ''),
  });
}
