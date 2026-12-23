'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';

/** null recalls the Pokemon into its ball. */
export async function setActivePokemon(pokemonId: number | null) {
  await requireRole('editor');
  await overlaysApi.post('/overlays/pokeball/active', { pokemonId });
  revalidatePath('/pokeball');
}
