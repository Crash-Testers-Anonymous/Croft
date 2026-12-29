'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';

/** Puts a Pokemon in one of the six balls; null recalls it. */
export async function setPartySlot(slot: number, pokemonId: number | null) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/pokeball/active', { slot, pokemonId });
  revalidatePath('/pokeball');
}
