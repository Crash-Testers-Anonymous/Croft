'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { core } from '@/lib/core';

export async function createAction(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  if (!name) return;
  const created = await core.post<{ id: number }>('/actions', { name, enabled: true });
  revalidatePath('/actions');
  redirect(`/actions/${created.id}`);
}

export async function toggleAction(id: number, on: boolean) {
  await core.post(`/actions/${id}`, { enabled: on });
  revalidatePath('/actions');
  revalidatePath(`/actions/${id}`);
}

export async function renameAction(id: number, formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  if (!name) return;
  await core.post(`/actions/${id}`, { name });
  revalidatePath('/actions');
  revalidatePath(`/actions/${id}`);
}

/** Plain text only — no markdown/rich-text editor for this field, see packages/db/src/schema.ts. */
export async function updateActionDescription(id: number, formData: FormData) {
  const description = String(formData.get('description') ?? '').trim();
  await core.post(`/actions/${id}`, { description: description || null });
  revalidatePath('/actions');
  revalidatePath(`/actions/${id}`);
  revalidatePath('/commands');
}

export async function deleteAction(id: number) {
  await core.del(`/actions/${id}`);
  revalidatePath('/actions');
  redirect('/actions');
}

export async function saveTrigger(id: number, formData: FormData) {
  const triggerType = String(formData.get('triggerType') ?? 'event');
  const conditionTreeRaw = String(formData.get('conditionTree') ?? '');
  const cooldownMs = Number(formData.get('cooldownMs') ?? 0);
  const cooldownScope = String(formData.get('cooldownScope') ?? 'global');
  const intervalMs = formData.get('intervalMs') ? Number(formData.get('intervalMs')) : undefined;
  const cronExpr = formData.get('cronExpr') ? String(formData.get('cronExpr')) : undefined;

  let conditionTree: unknown;
  if (conditionTreeRaw.trim()) {
    try {
      conditionTree = JSON.parse(conditionTreeRaw);
    } catch {
      throw new Error('Condition tree must be valid JSON');
    }
  }

  await core.put(`/actions/${id}/trigger`, {
    triggerType,
    conditionTree,
    cooldownMs,
    cooldownScope,
    intervalMs,
    cronExpr,
  });
  revalidatePath(`/actions/${id}`);
}

export async function saveSteps(id: number, formData: FormData) {
  const stepsRaw = String(formData.get('steps') ?? '[]');
  let steps: Array<{ stepType: string; params: Record<string, unknown> }>;
  try {
    steps = JSON.parse(stepsRaw);
  } catch {
    throw new Error('Steps must be valid JSON');
  }
  await core.put(`/actions/${id}/steps`, { steps });
  revalidatePath(`/actions/${id}`);
}

export async function testFireAction(id: number) {
  return core.post<{ ok: boolean; error?: string }>(`/actions/${id}/test-fire`, {});
}
