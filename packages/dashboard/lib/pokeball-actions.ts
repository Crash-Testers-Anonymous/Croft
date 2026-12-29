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
