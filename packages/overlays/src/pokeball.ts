/**
 * The pokeball overlay's state: which Pokemon is out. Names come from PokeAPI and sprites from its
 * sprite repository (github.com/PokeAPI/sprites), both fetched here so neither the browser source
 * nor the dashboard talks to a third party. No Pokemon artwork is committed to this repo.
 */
import { type Database, pokeballState } from '@streamtool/db';
import { eq } from 'drizzle-orm';

export interface Pokemon {
  id: number;
  name: string;
}

export class UnknownPokemonError extends Error {}

const STATE_ROW_ID = 1;
const REQUEST_TIMEOUT_MS = 8_000;
const apiUrl = () => process.env.POKEAPI_URL ?? 'https://pokeapi.co/api/v2';
const spriteBaseUrl = () =>
  process.env.POKEMON_SPRITE_BASE_URL ??
  'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';

let species: Promise<Pokemon[]> | null = null;
const sprites = new Map<number, Buffer>();

const displayName = (slug: string) =>
  slug
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

async function fetchSpecies(): Promise<Pokemon[]> {
  const res = await fetch(`${apiUrl()}/pokemon-species?limit=100000`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`PokeAPI: HTTP ${res.status}`);
  const body = (await res.json()) as { results: { name: string; url: string }[] };
  return body.results.map((r) => ({
    id: Number(r.url.match(/\/(\d+)\/?$/)?.[1]),
    name: displayName(r.name),
  }));
}

/** Cached for the life of the process; a failed fetch is not cached. */
export function listSpecies(): Promise<Pokemon[]> {
  species ??= fetchSpecies().catch((err) => {
    species = null;
    throw err;
  });
  return species;
}

export async function getSprite(id: number): Promise<Buffer | null> {
  if (!Number.isInteger(id) || id <= 0 || id > 100_000) return null;
  const cached = sprites.get(id);
  if (cached) return cached;
  const res = await fetch(`${spriteBaseUrl()}/${id}.png`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const sprite = Buffer.from(await res.arrayBuffer());
  sprites.set(id, sprite); // about 1 KB each, bounded by the number of Pokemon
  return sprite;
}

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
