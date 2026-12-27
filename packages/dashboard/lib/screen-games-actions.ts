'use server';

import { OUTFITS } from '@streamtool/shared';
import { revalidatePath } from 'next/cache';
import { requireExactRoles, requireRole } from '@/lib/authz';
import { core } from '@/lib/core';

const PAGES = ['/catch', '/drop', '/avatars'];
const refresh = () => {
  for (const page of PAGES) revalidatePath(page);
};

const flag = (form: FormData, name: string) => form.get(name) === 'on';
const num = (form: FormData, name: string) => Number(form.get(name));

export async function saveCatchSettings(form: FormData) {
  await requireRole('editor');
  const ball = (id: string) => ({
    cost: num(form, `${id}Cost`),
    rate: num(form, `${id}Chance`) / 100,
  });
  await core.put('/screen-games/catch/settings', {
    enabled: flag(form, 'enabled'),
    autoSpawn: flag(form, 'autoSpawn'),
    onlyWhileLive: flag(form, 'onlyWhileLive'),
    intervalMinutes: num(form, 'intervalMinutes'),
    durationSeconds: num(form, 'durationSeconds'),
    maxDexId: num(form, 'maxDexId'),
    maxThrows: num(form, 'maxThrows'),
    balls: { poke: ball('poke'), great: ball('great'), ultra: ball('ultra') },
  });
  refresh();
}

export async function saveDropSettings(form: FormData) {
  await requireRole('editor');
  await core.put('/screen-games/drop/settings', {
    enabled: flag(form, 'enabled'),
    parachute: flag(form, 'parachute'),
    plinko: flag(form, 'plinko'),
    entryCost: num(form, 'entryCost'),
    cooldownSeconds: num(form, 'cooldownSeconds'),
    maxPoints: num(form, 'maxPoints'),
    target: num(form, 'target') / 100,
    plinkoPoints: num(form, 'plinkoPoints'),
    multipliers: String(form.get('multipliers') ?? '')
      .split(',')
      .map((v) => Number(v.trim())),
    timezone: String(form.get('timezone') ?? ''),
  });
  refresh();
}

export async function saveAvatarSettings(form: FormData) {
  await requireRole('editor');
  await core.put('/screen-games/avatars/settings', {
    enabled: flag(form, 'enabled'),
    maxOnScreen: num(form, 'maxOnScreen'),
    idleMinutes: num(form, 'idleMinutes'),
    hugs: flag(form, 'hugs'),
    outfitPrices: Object.fromEntries(OUTFITS.map((o) => [o.id, num(form, `price_${o.id}`)])),
  });
  refresh();
}

export async function spawnNow() {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await core.post('/screen-games/catch/spawn');
  refresh();
}

export async function blockViewerAction(form: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const typed = String(form.get('viewer') ?? '').trim();
  const result = await core.post<{ matched: number; hidden: boolean }>('/screen-games/blocks', {
    platform: String(form.get('platform')),
    viewer: typed,
  });
  refresh();
  // Returned, not thrown: Next strips the message off an error thrown by a server action.
  if (result.matched > 0) return null;
  return result.hidden
    ? `Nobody seen yet goes by "${typed}". It will apply to that login name.`
    : `Nobody seen yet goes by "${typed}", so nobody was hidden. YouTube viewers can be hidden once they have chatted while a screen game or the chat log was on.`;
}

export async function unblockViewerAction(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await core.del(`/screen-games/blocks/${id}`);
  refresh();
}
