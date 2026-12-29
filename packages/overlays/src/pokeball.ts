/**
 * The pokeball overlay's state: a party of six balls, each with its own Pokemon or empty. Names and sprites come through the PokeAPI
 * code the catching game shares (@streamtool/db's pokeapi.ts), which caches them in Postgres.
 */
import {
  createPokeApi,
  type Database,
  dbPokeCache,
  type Pokemon,
  pokeballState,
} from '@streamtool/db';

export type { Pokemon };

export class UnknownPokemonError extends Error {}

export const PARTY_SIZE = 6;

/** Six places, in order; null is a closed ball. */
export type Party = (Pokemon | null)[];

let api = createPokeApi(null);

/** Called once at startup so fetched names and sprites survive a restart. */
export function usePokeCache(db: Database): void {
  api = createPokeApi(dbPokeCache(db));
}

export const listSpecies = () => api.listSpecies();
export const getSprite = (id: number) => api.getSprite(id);

export async function getParty(db: Database): Promise<Party> {
  const rows = await db.select().from(pokeballState);
  return Array.from({ length: PARTY_SIZE }, (_, i) => {
    const row = rows.find((r) => r.id === i + 1);
    return row?.pokemonId && row.name ? { id: row.pokemonId, name: row.name } : null;
  });
}

/** Puts a Pokemon in one ball (slot 1 to 6); null recalls it. Returns the whole party. */
export async function setPartySlot(db: Database, slot: number, id: number | null): Promise<Party> {
  let pokemon: Pokemon | null = null;
  if (id !== null) {
    pokemon = (await listSpecies()).find((s) => s.id === id) ?? null;
    if (!pokemon) throw new UnknownPokemonError(`no Pokemon with id ${id}`);
  }
  const values = { pokemonId: pokemon?.id ?? null, name: pokemon?.name ?? null };
  await db
    .insert(pokeballState)
    .values({ id: slot, ...values })
    .onConflictDoUpdate({ target: pokeballState.id, set: values });
  return getParty(db);
}
