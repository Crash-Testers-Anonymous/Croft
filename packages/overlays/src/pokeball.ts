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

export const BALLS = ['poke', 'great', 'ultra', 'master'] as const;
export type Ball = (typeof BALLS)[number];

/** One of the six places; no Pokemon is a closed ball. */
export interface PartySlot {
  ball: Ball;
  pokemon: Pokemon | null;
}

let api = createPokeApi(null);

/** Called once at startup so fetched names and sprites survive a restart. */
export function usePokeCache(db: Database): void {
  api = createPokeApi(dbPokeCache(db));
}

export const listSpecies = () => api.listSpecies();
export const getSprite = (id: number) => api.getSprite(id);

export async function getParty(db: Database): Promise<PartySlot[]> {
  const rows = await db.select().from(pokeballState);
  return Array.from({ length: PARTY_SIZE }, (_, i) => {
    const row = rows.find((r) => r.id === i + 1);
    return {
      ball: BALLS.find((b) => b === row?.ball) ?? 'poke',
      pokemon: row?.pokemonId && row.name ? { id: row.pokemonId, name: row.name } : null,
    };
  });
}

/** Changes one place (slot 1 to 6): its Pokemon (null recalls it), its kind of ball, or both.
 * Returns the whole party. */
export async function setPartySlot(
  db: Database,
  slot: number,
  change: { pokemonId?: number | null; ball?: Ball },
): Promise<PartySlot[]> {
  const set: Partial<typeof pokeballState.$inferInsert> = {};
  if (change.ball) set.ball = change.ball;
  if (change.pokemonId !== undefined) {
    const { pokemonId } = change;
    const pokemon =
      pokemonId === null ? null : (await listSpecies()).find((s) => s.id === pokemonId);
    if (pokemon === undefined) throw new UnknownPokemonError(`no Pokemon with id ${pokemonId}`);
    set.pokemonId = pokemon?.id ?? null;
    set.name = pokemon?.name ?? null;
  }
  await db
    .insert(pokeballState)
    .values({ id: slot, ...set })
    .onConflictDoUpdate({ target: pokeballState.id, set });
  return getParty(db);
}
