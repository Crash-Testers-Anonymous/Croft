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

/**
 * Quick-setup path for the single most common trigger shape: "run this action when someone
 * types !command". Building the raw condition tree by hand (the general saveTrigger form below,
 * kept for anything this doesn't cover) requires knowing the exact internal shape
 * packages/core/src/conditions.ts's evaluator expects — `{kind:'and'|'or', children:[...]}` /
 * `{kind:'clause', clause:{...}}` — and packages/core/src/commands.ts's derivation logic that
 * powers the /commands page and the in-chat chat.help step specifically requires a
 * `{kind:'keyword', field:'command', pattern:...}` clause (not just any string match) to
 * recognize this as a command at all. There was no dedicated place to do this correctly without
 * already knowing that shape — this is that place.
 */
export async function saveChatCommandTrigger(id: number, formData: FormData) {
  const command = String(formData.get('command') ?? '')
    .trim()
    .replace(/^!/, ''); // the leading "!" is chat-platform convention, not part of the stored command name — see packages/twitch/src/chat.ts's parsing
  if (!command) throw new Error('Command name is required.');

  const minLevel = String(formData.get('minLevel') ?? 'everyone');
  const cooldownMs = Number(formData.get('cooldownMs') ?? 0);
  const cooldownScope = String(formData.get('cooldownScope') ?? 'global');

  const children: unknown[] = [
    { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
    { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: command } },
  ];
  if (minLevel !== 'everyone') {
    children.push({ kind: 'clause', clause: { kind: 'userLevel', min: minLevel } });
  }

  await core.put(`/actions/${id}/trigger`, {
    triggerType: 'event',
    conditionTree: { kind: 'and', children },
    cooldownMs,
    cooldownScope,
  });
  revalidatePath(`/actions/${id}`);
  revalidatePath('/commands');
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
