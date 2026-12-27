/**
 * The pokeball overlay's state: which Pokemon is out. Names and sprites come through the PokeAPI
 * code the catching game shares (@streamtool/db's pokeapi.ts), which caches them in Postgres.
 */
import {
  createPokeApi,
  type Database,
  dbPokeCache,
  type Pokemon,
  pokeballState,
} from '@streamtool/db';
import { eq } from 'drizzle-orm';

export type { Pokemon };

export class UnknownPokemonError extends Error {}

const STATE_ROW_ID = 1;

let api = createPokeApi(null);

/** Called once at startup so fetched names and sprites survive a restart. */
export function usePokeCache(db: Database): void {
  api = createPokeApi(dbPokeCache(db));
}

export const listSpecies = () => api.listSpecies();
export const getSprite = (id: number) => api.getSprite(id);

export async function getActivePokemon(db: Database): Promise<Pokemon | null> {
  const [row] = await db.select().from(pokeballState).where(eq(pokeballState.id, STATE_ROW_ID));
  return row?.pokemonId && row.name ? { id: row.pokemonId, name: row.name } : null;
}

/** null recalls the Pokemon into its ball. */
export async function setActivePokemon(db: Database, id: number | null): Promise<Pokemon | null> {
  let pokemon: Pokemon | null = null;
  if (id !== null) {
    pokemon = (await listSpecies()).find((s) => s.id === id) ?? null;
    if (!pokemon) throw new UnknownPokemonError(`no Pokemon with id ${id}`);
  }
  const values = { pokemonId: pokemon?.id ?? null, name: pokemon?.name ?? null };
  await db
    .insert(pokeballState)
    .values({ id: STATE_ROW_ID, ...values })
    .onConflictDoUpdate({ target: pokeballState.id, set: values });
  return pokemon;
}
