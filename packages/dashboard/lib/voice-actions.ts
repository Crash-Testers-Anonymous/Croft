'use server';

import { parseWords, type VoiceMode, type VoiceWord } from '@streamtool/shared/voice';
import { revalidatePath } from 'next/cache';
import type { FormResult } from '@/components/ResultForm';
import { requireRole } from '@/lib/authz';
import { CoreApiError, core } from '@/lib/core';

export interface VoiceTrigger {
  id: number;
  name: string;
  enabled: boolean;
  mode: VoiceMode;
  words: VoiceWord[];
  exceptions: string[];
  cooldownSeconds: number;
  actionId: number | null;
}

async function answer(work: () => Promise<string>): Promise<FormResult> {
  try {
    const message = await work();
    revalidatePath('/voice');
    return { ok: true, message };
  } catch (err) {
    if (err instanceof CoreApiError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function saveVoiceTrigger(id: number | null, form: FormData): Promise<FormResult> {
  await requireRole('editor');
  const words = parseWords(String(form.get('words') ?? ''));
  if (words.length === 0) return { ok: false, message: 'Type at least one word to listen for.' };
  const body = {
    name: String(form.get('name') ?? ''),
    enabled: form.get('enabled') === 'on',
    mode: String(form.get('mode')),
    words,
    exceptions: String(form.get('exceptions') ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
    cooldownSeconds: Number(form.get('cooldownSeconds')) || 0,
    actionId: Number(form.get('actionId')) || null,
  };
  return answer(async () => {
    if (id === null) await core.post('/voice/triggers', body);
    else await core.put(`/voice/triggers/${Number(id)}`, body);
    return `Saved with ${words.length} ${words.length === 1 ? 'word' : 'words'}.`;
  });
}

export async function deleteVoiceTrigger(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.del(`/voice/triggers/${Number(id)}`);
    return 'Deleted.';
  });
}

export async function testVoice(form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const text = String(form.get('text') ?? '');
    const { heard } = await core.post<{ heard: { name: string; word: string }[] }>('/voice/test', {
      text,
    });
    return heard.length === 0
      ? 'Nothing would run.'
      : `Would run: ${heard.map((h) => `${h.name} (${h.word})`).join(', ')}`;
  });
}
