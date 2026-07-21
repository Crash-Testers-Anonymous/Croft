'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/personas';

function parseJsonField(raw: string | null, fallback: Record<string, unknown> = {}) {
  if (!raw?.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Must be valid JSON');
  }
}

export async function createPersona(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  const systemPrompt = String(formData.get('systemPrompt') ?? '').trim();
  const ollamaModel = String(formData.get('ollamaModel') ?? '').trim();
  if (!name || !systemPrompt || !ollamaModel)
    throw new Error('Name, system prompt, and model are required');

  await db()
    .insert(schema.personas)
    .values({
      name,
      systemPrompt,
      ollamaModel,
      avatarUrl: String(formData.get('avatarUrl') ?? '').trim() || null,
      memoryScope: String(formData.get('memoryScope') ?? 'session'),
      cooldownMs: Number(formData.get('cooldownMs') ?? 0),
      triggerConfig: parseJsonField(String(formData.get('triggerConfig') ?? '')),
      moodModifiers: parseJsonField(String(formData.get('moodModifiers') ?? '')),
      enabled: true,
    });
  revalidatePath(PATH);
}

export async function updatePersona(id: number, formData: FormData) {
  await requireRole('editor');
  await db()
    .update(schema.personas)
    .set({
      name: String(formData.get('name') ?? '').trim(),
      systemPrompt: String(formData.get('systemPrompt') ?? '').trim(),
      ollamaModel: String(formData.get('ollamaModel') ?? '').trim(),
      avatarUrl: String(formData.get('avatarUrl') ?? '').trim() || null,
      memoryScope: String(formData.get('memoryScope') ?? 'session'),
      cooldownMs: Number(formData.get('cooldownMs') ?? 0),
      triggerConfig: parseJsonField(String(formData.get('triggerConfig') ?? '')),
      moodModifiers: parseJsonField(String(formData.get('moodModifiers') ?? '')),
      updatedAt: new Date(),
    })
    .where(eq(schema.personas.id, id));
  revalidatePath(PATH);
}

export async function deletePersona(id: number) {
  await requireRole('editor');
  await db().delete(schema.personas).where(eq(schema.personas.id, id));
  revalidatePath(PATH);
}
