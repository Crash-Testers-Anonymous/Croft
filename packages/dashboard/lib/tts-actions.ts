'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { ttsApi } from '@/lib/tts';

const PATH = '/tts';

export async function skipQueue() {
  await requireRole('editor');
  await ttsApi.post('/queue/skip', {});
  revalidatePath(PATH);
}

export async function removeQueueItem(id: string) {
  await requireRole('editor');
  await ttsApi.del(`/queue/${id}`);
  revalidatePath(PATH);
}

export async function uploadSfx(formData: FormData) {
  await requireRole('editor');
  await ttsApi.post('/sfx', formData);
  revalidatePath(PATH);
}

export async function deleteSfx(id: number) {
  await requireRole('editor');
  await ttsApi.del(`/sfx/${id}`);
  revalidatePath(PATH);
}

export async function addVoiceProfile(formData: FormData) {
  await requireRole('editor');
  await ttsApi.post('/voices', {
    platform: String(formData.get('platform')),
    userId: String(formData.get('userId')),
    username: String(formData.get('username') ?? ''),
    engine: String(formData.get('engine')),
    voiceId: String(formData.get('voiceId')),
  });
  revalidatePath(PATH);
}

export async function deleteVoiceProfile(id: number) {
  await requireRole('editor');
  await ttsApi.del(`/voices/${id}`);
  revalidatePath(PATH);
}

export async function saveTtsSettings(formData: FormData) {
  await requireRole('editor');
  await ttsApi.post('/settings', {
    defaultEngine: String(formData.get('defaultEngine')),
    chatTts: {
      enabled: formData.get('chatTtsEnabled') === 'on',
      minUserLevel: String(formData.get('minUserLevel')),
      maxMessageLength: Number(formData.get('maxMessageLength') ?? 200),
      blockedWords: String(formData.get('blockedWords') ?? '')
        .split(',')
        .map((w) => w.trim())
        .filter(Boolean),
    },
    costControl: {
      dailyCloudCharacterBudget: Number(formData.get('dailyCloudCharacterBudget') ?? 0),
      perUserCloudCooldownMs: Number(formData.get('perUserCloudCooldownMs') ?? 0),
    },
  });
  revalidatePath(PATH);
}

export async function saveEngineCredentials(engine: string, formData: FormData) {
  await requireRole('editor');
  const entries: Record<string, string> = {};
  for (const [k, v] of formData.entries()) entries[k] = String(v);
  await ttsApi.post(`/settings/credentials/${engine}`, entries);
  revalidatePath(PATH);
}
