'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { type FormField, parseSettingsForm } from '@/lib/overlay-settings-form';
import { overlaysApi } from '@/lib/overlays';

export async function saveAlertVariant(id: number | null, eventType: string, formData: FormData) {
  await requireRole('editor');
  const { schema } = await overlaysApi.get<{ schema: FormField[] }>('/overlays/alerts/variants');
  // the unit picker is only drawn for gifts
  const fields = schema.filter((f) => f.key !== 'unit' || eventType === 'gift');
  const body = {
    eventType,
    name: String(formData.get('name') ?? ''),
    minAmount: Number(formData.get('minAmount') || 0),
    enabled: formData.get('enabled') !== null,
    config: parseSettingsForm(fields, formData),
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

export async function testFireAlert(
  eventType: string,
  variantId: number | null,
  amount: number,
  unit?: string,
) {
  await requireRole('editor');
  return overlaysApi.post<{ delivered: number }>('/overlays/alerts/test-fire', {
    eventType,
    variantId,
    amount,
    unit,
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

export interface Person {
  platform: string;
  userId: string;
  username: string;
  displayName: string;
}

export async function searchPeople(query: string) {
  await requireRole('editor');
  return overlaysApi.get<Person[]>(`/overlays/shoutout/people?q=${encodeURIComponent(query)}`);
}

export async function addShoutoutFriend(platform: string, userId: string) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/shoutout/friends', { platform, userId });
  revalidatePath('/alerts');
}

export async function removeShoutoutFriend(id: number) {
  await requireRole('editor');
  await overlaysApi.del(`/overlays/shoutout/friends/${Number(id)}`);
  revalidatePath('/alerts');
}
