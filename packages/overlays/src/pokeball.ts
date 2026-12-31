/**
 * The pokeball overlay's state: a party of six balls, each with its own Pokemon or empty. Names and sprites come through the PokeAPI
 * code the catching game shares (@streamtool/db's pokeapi.ts), which caches them in Postgres.
 */
import {
  createPokeApi,
  type Database,
  dbPokeCache,
  type Pokemon,
  pokeballSets,
  pokeballState,
} from '@streamtool/db';
import { eq } from 'drizzle-orm';

export type { Pokemon };

export class UnknownPokemonError extends Error {}

export const PARTY_SIZE = 6;

/** One of the six places; no Pokemon is a closed ball. */
export interface PartySlot {
  /** An id of shared's POKEBALLS. */
  ball: string;
  pokemon: Pokemon | null;
}

let api = createPokeApi(null);

/** Called once at startup so fetched names and sprites survive a restart. */
export function usePokeCache(db: Database): void {
  api = createPokeApi(dbPokeCache(db));
}

export const listSpecies = () => api.listSpecies();
export const getSprite = (id: number) => api.getSprite(id);
export const getBallSprite = (id: string) => api.getBallSprite(id);

export async function getParty(db: Database): Promise<PartySlot[]> {
  const rows = await db.select().from(pokeballState);
  return Array.from({ length: PARTY_SIZE }, (_, i) => {
    const row = rows.find((r) => r.id === i + 1);
    return {
      ball: row?.ball ?? 'stream',
      pokemon: row?.pokemonId && row.name ? { id: row.pokemonId, name: row.name } : null,
    };
  });
}

/** Changes one place (slot 1 to 6): its Pokemon (null recalls it), its kind of ball, or both.
 * Returns the whole party. */
export async function setPartySlot(
  db: Database,
  slot: number,
  change: { pokemonId?: number | null; ball?: string },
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

/** Closes all six balls. Each place keeps its kind of ball. */
export async function clearParty(db: Database): Promise<PartySlot[]> {
  await db.update(pokeballState).set({ pokemonId: null, name: null });
  return getParty(db);
}

// --- Saved sets ---

export const SET_NAME_MAX = 64;

export interface PokeballSet {
  id: number;
  name: string;
  party: PartySlot[];
}

export async function listSets(db: Database): Promise<PokeballSet[]> {
  return db.select().from(pokeballSets).orderBy(pokeballSets.name);
}

/** Saves the party on screen under a name; a set that already has the name is replaced. */
export async function saveSet(db: Database, name: string): Promise<PokeballSet> {
  const party = await getParty(db);
  const [saved] = await db
    .insert(pokeballSets)
    .values({ name, party })
    .onConflictDoUpdate({ target: pokeballSets.name, set: { party } })
    .returning();
  if (!saved) throw new Error('the set was not saved');
  return saved;
}

/** Puts a saved set on screen, all six places at once. Null when there is no such set. */
export async function loadSet(db: Database, id: number): Promise<PartySlot[] | null> {
  const [saved] = await db.select().from(pokeballSets).where(eq(pokeballSets.id, id));
  if (!saved) return null;
  await db.transaction(async (tx) => {
    for (const [i, { ball, pokemon }] of saved.party.entries()) {
      const set = { ball, pokemonId: pokemon?.id ?? null, name: pokemon?.name ?? null };
      await tx
        .insert(pokeballState)
        .values({ id: i + 1, ...set })
        .onConflictDoUpdate({ target: pokeballState.id, set });
    }
  });
  return getParty(db);
}

/** False when there is no such set. */
export async function deleteSet(db: Database, id: number): Promise<boolean> {
  const gone = await db.delete(pokeballSets).where(eq(pokeballSets.id, id)).returning();
  return gone.length > 0;
}
