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

/** The moderationAssist checkbox is a dedicated, deliberate control on top of the raw
 * triggerConfig JSON textarea (not a replacement for it) — a real automod feature ("let an LLM
 * decide whether to flag/delete/timeout a viewer's message") deserves a clear on/off switch a
 * streamer can see and toggle without editing JSON, even though the underlying persisted shape is
 * still just `triggerConfig.moderationAssist: boolean` (see packages/ai/src/triggers.ts's
 * isModerationAssistEnabled). The checkbox always wins over whatever the textarea itself
 * contains for this one key — same "the explicit form field is the source of truth" precedent as
 * every other typed field on this form overriding what a hand-edited JSON blob might also claim. */
function withModerationAssist(
  config: Record<string, unknown>,
  formData: FormData,
): Record<string, unknown> {
  return { ...config, moderationAssist: formData.get('moderationAssist') === 'on' };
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
      triggerConfig: withModerationAssist(
        parseJsonField(String(formData.get('triggerConfig') ?? '')),
        formData,
      ),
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
      triggerConfig: withModerationAssist(
        parseJsonField(String(formData.get('triggerConfig') ?? '')),
        formData,
      ),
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
