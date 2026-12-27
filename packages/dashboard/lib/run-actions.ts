'use server';

import { revalidatePath } from 'next/cache';
import { requireExactRoles, requireRole } from '@/lib/authz';
import { CoreApiError, core } from '@/lib/core';
import { HISTORY_ROLES } from '@/lib/history-access';
import { buildStep } from '@/lib/step-builder';

/** Returns core's refusal as text: a thrown server-action error loses its message in production. */
export async function rerunAction(runId: number): Promise<string> {
  await requireExactRoles(HISTORY_ROLES);
  try {
    await core.post(`/action-runs/${runId}/rerun`, {});
  } catch (err) {
    if (!(err instanceof CoreApiError)) throw err;
    try {
      return (JSON.parse(err.message) as { error: string }).error;
    } catch {
      return err.message;
    }
  }
  revalidatePath('/history');
  return 'started again';
}

export async function saveHistorySettings(formData: FormData) {
  await requireExactRoles(HISTORY_ROLES);
  await core.put('/action-history/settings', { keepDays: Number(formData.get('keepDays') ?? 7) });
  revalidatePath('/history');
}

export async function clearQueued() {
  await requireExactRoles(HISTORY_ROLES);
  await core.del('/action-runs/queued');
  revalidatePath('/history');
}

export async function saveQueue(actionId: number, formData: FormData) {
  await requireRole('editor');
  const queue = String(formData.get('queue') ?? '').trim();
  await core.put(`/actions/${actionId}/queue`, { queue: queue || null });
  revalidatePath(`/actions/${actionId}`);
}

export async function saveTimerRule(actionId: number, formData: FormData) {
  await requireRole('editor');
  await core.put(`/actions/${actionId}/timer-rule`, {
    onlyWhenLive: formData.get('onlyWhenLive') === 'on',
    minChatLines: Number(formData.get('minChatLines') || 0),
  });
  revalidatePath('/timers');
}

/** A rotating message on a timer, in one form: action, trigger, step and gates. */
export async function createRotatingTimer(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  const minutes = Number(formData.get('minutes'));
  if (!name) throw new Error('Name is required.');
  if (!(minutes >= 1)) throw new Error('The interval must be at least 1 minute.');
  formData.set('kind', 'chat.rotate');
  const step = buildStep(formData);

  const { id } = await core.post<{ id: number }>('/actions', { name, enabled: true });
  await core.put(`/actions/${id}/steps`, { steps: [step] });
  // Gates go in before the schedule, so the timer cannot fire ungated in between.
  await core.put(`/actions/${id}/timer-rule`, {
    onlyWhenLive: formData.get('onlyWhenLive') === 'on',
    minChatLines: Number(formData.get('minChatLines') || 0),
  });
  await core.put(`/actions/${id}/trigger`, {
    triggerType: 'timer',
    intervalMs: Math.round(minutes * 60_000),
  });
  revalidatePath('/timers');
  revalidatePath('/actions');
}
