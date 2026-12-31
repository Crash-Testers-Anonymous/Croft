'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';

/** Changes one of the six places: its Pokemon (null recalls it) or its kind of ball. */
export async function setPartySlot(
  slot: number,
  change: { pokemonId: number | null } | { ball: string },
) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/pokeball/active', { slot, ...change });
  revalidatePath('/pokeball');
}

/** Closes all six balls; saved sets stay. */
export async function clearParty() {
  await requireRole('editor');
  await overlaysApi.post('/overlays/pokeball/clear');
  revalidatePath('/pokeball');
}

/** Saves the party on screen under a name, over a set that already has it. */
export async function savePokeballSet(name: string) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/pokeball/sets', { name });
  revalidatePath('/pokeball');
}

export async function loadPokeballSet(id: number) {
  await requireRole('editor');
  await overlaysApi.post(`/overlays/pokeball/sets/${id}/load`);
  revalidatePath('/pokeball');
}

export async function deletePokeballSet(id: number) {
  await requireRole('editor');
  await overlaysApi.del(`/overlays/pokeball/sets/${id}`);
  revalidatePath('/pokeball');
}
