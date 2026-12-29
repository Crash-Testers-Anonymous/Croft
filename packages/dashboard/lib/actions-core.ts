'use server';

import { ACTION_DESCRIPTIONS, STARTER_COMMANDS } from '@streamtool/shared';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ForbiddenError, requireExactRoles, requireRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { addsRawObs, buildStep, type Step } from '@/lib/step-builder';

/** Every platform a chat command's `platform` condition clause can target — kept here (not
 * imported from @streamtool/shared's Platform type) since this file only needs the literal list
 * for the "all checked = no restriction" comparison in saveChatCommandTrigger below, not the
 * type itself. */
const ALL_PLATFORMS = ['twitch', 'youtube', 'tiktok'];

export async function createAction(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) return;
  const created = await core.post<{ id: number }>('/actions', { name, enabled: true });
  revalidatePath('/actions');
  redirect(`/actions/${created.id}`);
}

export async function toggleAction(id: number, on: boolean) {
  await requireRole('editor');
  await core.post(`/actions/${id}`, { enabled: on });
  revalidatePath('/actions');
  revalidatePath(`/actions/${id}`);
}

export async function renameAction(id: number, formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) return;
  await core.post(`/actions/${id}`, { name });
  revalidatePath('/actions');
  revalidatePath(`/actions/${id}`);
}

/** Plain text only — no markdown/rich-text editor for this field, see packages/db/src/schema.ts. */
export async function updateActionDescription(id: number, formData: FormData) {
  await requireRole('editor');
  const description = String(formData.get('description') ?? '').trim();
  await core.post(`/actions/${id}`, { description: description || null });
  revalidatePath('/actions');
  revalidatePath(`/actions/${id}`);
  revalidatePath('/commands');
}

export async function deleteAction(id: number) {
  await requireRole('editor');
  await core.del(`/actions/${id}`);
  revalidatePath('/actions');
  redirect('/actions');
}

export async function saveTrigger(id: number, formData: FormData) {
  await requireRole('editor');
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
  await requireExactRoles(['owner', 'editor', 'mod']);
  const command = String(formData.get('command') ?? '')
    .trim()
    .replace(/^!/, ''); // the leading "!" is chat-platform convention, not part of the stored command name — see packages/twitch/src/chat.ts's parsing
  if (!command) throw new Error('Command name is required.');

  const minLevel = String(formData.get('minLevel') ?? 'everyone');
  const cooldownMs = Number(formData.get('cooldownMs') ?? 0);
  const cooldownScope = String(formData.get('cooldownScope') ?? 'global');
  // Multiple checkboxes share the name "platforms" — formData.getAll collects every checked
  // value. Empty/all-checked both mean "no restriction" (omit the clause entirely) so an
  // existing command that never set this keeps firing everywhere rather than silently narrowing.
  const platforms = formData.getAll('platforms').map(String);

  const children: unknown[] = [
    { kind: 'clause', clause: { kind: 'eventType', values: ['chat.command'] } },
    { kind: 'clause', clause: { kind: 'keyword', field: 'command', pattern: command } },
  ];
  if (minLevel !== 'everyone') {
    children.push({ kind: 'clause', clause: { kind: 'userLevel', min: minLevel } });
  }
  if (platforms.length > 0 && platforms.length < ALL_PLATFORMS.length) {
    children.push({ kind: 'clause', clause: { kind: 'platform', values: platforms } });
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

/**
 * The Commands page's "link to an existing action" creation path — ActionForm's action prop is
 * `(formData) => Promise<unknown>`, so it can't bind a per-submission actionId the way
 * `saveChatCommandTrigger.bind(null, id)` does for a FIXED id known at render time; the target
 * action here is chosen live via a <select>, so it has to travel inside formData instead.
 */
export async function linkCommandToAction(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const actionId = Number(formData.get('actionId'));
  if (!actionId) throw new Error('Pick an action to link this command to.');
  await saveChatCommandTrigger(actionId, formData);
}

/**
 * The Commands page's "plain chat response" creation path — a command that needs no action
 * authoring at all. Creates a brand-new action (name derived from the command), gives it a
 * chat.command trigger via saveChatCommandTrigger above, and a single chat.send step with the
 * given reply text. The Commands page's other creation path, "link to an existing action",
 * needs none of this — it just calls saveChatCommandTrigger directly against an action the
 * streamer already built on the Actions page.
 */
export async function createSimpleReplyCommand(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const command = String(formData.get('command') ?? '')
    .trim()
    .replace(/^!/, '');
  if (!command) throw new Error('Command name is required.');
  const reply = String(formData.get('reply') ?? '').trim();
  if (!reply) throw new Error('Reply text is required.');

  const created = await core.post<{ id: number }>('/actions', {
    name: `!${command}`,
    enabled: true,
  });
  await saveChatCommandTrigger(created.id, formData);
  await core.put(`/actions/${created.id}/steps`, {
    steps: [{ stepType: 'chat.send', params: { message: reply } }],
  });
  revalidatePath('/commands');
  revalidatePath('/actions');
}

/**
 * One-click setup for the built-in chat commands core ships an action step for (quote system,
 * points balance/give/leaderboard, chat games) but that otherwise need the same
 * create-action → chat.command trigger → steps sequence as createSimpleReplyCommand above —
 * this is that sequence, pointed at a fixed stepType instead of a streamer-typed chat.send
 * message. Everyone-permission, no cooldown, all platforms — a streamer who wants something
 * different edits it afterward on the Actions page like any other command, same as every other
 * command created through this page.
 */
export async function createStarterCommand(key: string) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const preset = STARTER_COMMANDS[key];
  if (!preset) throw new Error(`Unknown starter command "${key}"`);

  const created = await core.post<{ id: number }>('/actions', {
    name: `!${preset.command}`,
    enabled: true,
    description: ACTION_DESCRIPTIONS[`!${preset.command}`],
  });
  const triggerForm = new FormData();
  triggerForm.set('command', preset.command);
  triggerForm.set('minLevel', preset.minLevel ?? 'everyone');
  triggerForm.set('cooldownMs', String(preset.cooldownMs ?? 0));
  triggerForm.set('cooldownScope', 'global');
  await saveChatCommandTrigger(created.id, triggerForm);
  await core.put(`/actions/${created.id}/steps`, {
    steps: [{ stepType: preset.stepType, params: {} }],
  });
  revalidatePath('/commands');
  revalidatePath('/actions');
}

/** Saves an action's steps. A free-form OBS request can only be added by the owner. */
async function putSteps(id: number, role: string, steps: Step[]) {
  if (role !== 'owner' && addsRawObs([], steps)) {
    const current = await core.get<Step[]>(`/actions/${id}/steps`);
    if (addsRawObs(current, steps)) {
      throw new ForbiddenError('Only the owner can add or change a raw OBS request.');
    }
  }
  await core.put(`/actions/${id}/steps`, { steps });
  revalidatePath(`/actions/${id}`);
}

export async function addStep(id: number, formData: FormData) {
  const { role } = await requireRole('editor');
  const current = await core.get<Step[]>(`/actions/${id}/steps`);
  const kept = current.map((s) => ({ stepType: s.stepType, params: s.params }));
  await putSteps(id, role, [...kept, buildStep(formData)]);
}

export async function saveSteps(id: number, formData: FormData) {
  const { role } = await requireRole('editor');
  const stepsRaw = String(formData.get('steps') ?? '[]');
  let steps: Array<{ stepType: string; params: Record<string, unknown> }>;
  try {
    steps = JSON.parse(stepsRaw);
  } catch {
    throw new Error('Steps must be valid JSON');
  }
  await putSteps(id, role, steps);
}

export async function testFireAction(id: number) {
  await requireRole('editor');
  return core.post<{ ok: boolean; error?: string }>(`/actions/${id}/test-fire`, {});
}
