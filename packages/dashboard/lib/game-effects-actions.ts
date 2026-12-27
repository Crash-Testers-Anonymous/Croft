'use server';

import type { EffectDefinition } from '@streamtool/shared';
import { revalidatePath } from 'next/cache';
import type { FormResult } from '@/components/ResultForm';
import { requireExactRoles, requireRole } from '@/lib/authz';
import { CoreApiError, core } from '@/lib/core';
import {
  commandLines,
  effectPatch,
  keyLines,
  numberOrNull,
  problemText,
  textOrNull,
} from '@/lib/game-effects';

const PATH = '/game-effects';
const GUESTS = '/game-effects/guests';

async function answer(work: () => Promise<Partial<FormResult> | undefined>): Promise<FormResult> {
  try {
    const result = await work();
    return { ok: true, message: 'Saved.', ...result };
  } catch (err) {
    const message =
      err instanceof CoreApiError ? problemText(err.message) : 'core is not reachable.';
    return { ok: false, message };
  } finally {
    revalidatePath(PATH);
    revalidatePath(GUESTS);
  }
}

// Mods run the stream day to day, so they can pause and take effects back. Everything that changes
// prices, games or commands is for editors.
export async function setPaused(paused: boolean): Promise<void> {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await core.post('/game-effects/pause', { paused });
  revalidatePath(PATH);
}

export async function cancelRequest(id: number): Promise<FormResult> {
  await requireExactRoles(['owner', 'editor', 'mod']);
  return answer(async () => {
    await core.post(`/game-effects/requests/${id}/cancel`);
    return { message: 'Taken back.' };
  });
}

export async function unblockViewer(id: number): Promise<FormResult> {
  await requireExactRoles(['owner', 'editor', 'mod']);
  return answer(async () => {
    await core.del(`/game-effects/blocks/${id}`);
    return { message: 'Allowed again.' };
  });
}

export async function setEnabled(_id: number, enabled: boolean): Promise<void> {
  await requireRole('editor');
  await core.put('/game-effects/settings', { enabled });
  revalidatePath(PATH);
}

export async function saveSettings(form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.put('/game-effects/settings', {
      allowOffline: form.get('allowOffline') === 'on',
      chatReplies: form.get('chatReplies') === 'on',
      maxParallel: Number(form.get('maxParallel')),
      maxQueue: Number(form.get('maxQueue')),
      maxWaitSeconds: Number(form.get('maxWaitSeconds')),
      pointsPerBit: Number(form.get('pointsPerBit')),
      pointsPerTip: Number(form.get('pointsPerTip')),
      pointsPerSub: Number(form.get('pointsPerSub')),
      publicUrl: textOrNull(form.get('publicUrl')),
    });
    return undefined;
  });
}

export async function addGame(form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const game = await core.post<{ id: number; name: string }>('/game-effects/games', {
      packId: String(form.get('packId')),
      playerName: textOrNull(form.get('playerName')),
    });
    return { message: `${game.name} is added.` };
  });
}

export async function saveGame(id: number, form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.put(`/game-effects/games/${id}`, {
      name: String(form.get('name') ?? ''),
      playerName: textOrNull(form.get('playerName')),
      connectorRef: textOrNull(form.get('connectorRef')),
    });
    return undefined;
  });
}

export async function playGame(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.put('/game-effects/settings', { activeGameId: id });
    return { message: 'This game is on the menu now.' };
  });
}

export async function deleteGame(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.del(`/game-effects/games/${id}`);
    return { message: 'Removed.' };
  });
}

export async function checkGame(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(() => core.post(`/game-effects/games/${id}/check`));
}

export async function newGameToken(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const { token } = await core.post<{ token: string }>(`/game-effects/games/${id}/token`);
    return {
      message: 'Copy this now, it is not shown again. A token from before no longer works.',
      secret: token,
    };
  });
}

export async function importModEffects(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const { added } = await core.post<{ added: number }>(`/game-effects/games/${id}/import`);
    return { message: `${added} new effects, switched off until you set a price.` };
  });
}

export async function toggleEffect(id: number, enabled: boolean): Promise<void> {
  await requireRole('editor');
  await core.put(`/game-effects/effects/${id}`, { enabled });
  revalidatePath(PATH);
}

export async function saveEffect(
  id: number,
  definition: EffectDefinition | null,
  form: FormData,
): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.put(`/game-effects/effects/${id}`, effectPatch(form, definition));
    return undefined;
  });
}

export async function testEffect(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(() => core.post(`/game-effects/effects/${id}/test`));
}

export async function deleteEffect(id: number): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.del(`/game-effects/effects/${id}`);
    return { message: 'Removed.' };
  });
}

export async function addOwnEffect(
  gameId: number,
  connector: string,
  form: FormData,
): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const name = String(form.get('name') ?? '').trim();
    const undo = commandLines(form.get('undo'));
    const definition =
      connector === 'keys'
        ? { keys: keyLines(form.get('keys')), group: 'keys' }
        : { run: commandLines(form.get('run')), ...(undo.length > 0 ? { undo } : {}) };
    await core.post(`/game-effects/games/${gameId}/effects`, {
      key: name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^[^a-z]+|_+$/g, '')
        .slice(0, 32),
      name,
      kind: String(form.get('kind')),
      pricePoints: numberOrNull(form.get('pricePoints')),
      cooldownSeconds: Number(form.get('cooldownSeconds') || 0),
      durationSeconds: Number(form.get('durationSeconds') || 0),
      definition,
    });
    return { message: `${name} is added.` };
  });
}

// --- Guests ---

export async function addGuest(form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const guest = await core.post<{ name: string }>('/game-effects/guests', {
      login: String(form.get('login') ?? ''),
      playerName: textOrNull(form.get('playerName')),
      regular: form.get('regular') === 'on',
    });
    return { message: `${guest.name}'s chat can join in now.` };
  });
}

export async function restartGuest(login: string): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.post('/game-effects/guests', { login });
    return { message: 'The session is on.' };
  });
}

export async function saveGuest(id: number, form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.put(`/game-effects/guests/${id}`, {
      playerName: textOrNull(form.get('playerName')),
      regular: form.get('regular') === 'on',
    });
    return undefined;
  });
}

export async function inviteGuest(id: number, form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    const { url } = await core.post<{ url: string }>(`/game-effects/guests/${id}/invite`, {
      hours: Number(form.get('hours')),
    });
    return {
      message: 'Send this link to your guest. It works once, and only for their Twitch account.',
      secret: url,
    };
  });
}

export async function endGuest(id: number, forget: boolean): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.post(`/game-effects/guests/${id}/end`, { forget });
    return { message: 'The session has ended.' };
  });
}

export async function saveTarget(form: FormData): Promise<FormResult> {
  await requireRole('editor');
  return answer(async () => {
    await core.put('/game-effects/settings', { target: String(form.get('target')) });
    return undefined;
  });
}
