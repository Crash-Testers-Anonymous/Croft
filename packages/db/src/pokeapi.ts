/**
 * PokeAPI access shared by the pokeball overlay and the catching game. Names come from PokeAPI,
 * sprites from its sprite repository (github.com/PokeAPI/sprites); both are fetched server side so
 * neither the browser source nor the dashboard talks to a third party, and both are kept in
 * Postgres. No Pokemon artwork is committed to this repo.
 */
import { eq } from 'drizzle-orm';
import type { Database } from './client.js';
import { pokeapiCache } from './schema.js';

export interface Pokemon {
  id: number;
  name: string;
}

export interface PokeCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export function dbPokeCache(db: Database): PokeCache {
  return {
    async get(key) {
      const [row] = await db.select().from(pokeapiCache).where(eq(pokeapiCache.key, key));
      return row?.value ?? null;
    },
    async set(key, value) {
      await db.insert(pokeapiCache).values({ key, value }).onConflictDoNothing();
    },
  };
}

const REQUEST_TIMEOUT_MS = 8_000;
const apiUrl = () => process.env.POKEAPI_URL ?? 'https://pokeapi.co/api/v2';
const spriteBaseUrl = () =>
  process.env.POKEMON_SPRITE_BASE_URL ??
  'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';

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

/** `cache` null keeps everything in memory only. A broken cache never breaks the game. */
export function createPokeApi(cache: PokeCache | null) {
  let species: Promise<Pokemon[]> | null = null;
  const sprites = new Map<number, Buffer>(); // about 1 KB each, bounded by the number of Pokemon

  const read = (key: string) => cache?.get(key).catch(() => null) ?? Promise.resolve(null);
  const write = (key: string, value: string) => cache?.set(key, value).catch(() => {});

  async function loadSpecies(): Promise<Pokemon[]> {
    const stored = await read('species');
    if (stored) return JSON.parse(stored) as Pokemon[];
    const list = await fetchSpecies();
    await write('species', JSON.stringify(list));
    return list;
  }

  return {
    /** Kept in memory for the life of the process; a failed fetch is not cached. */
    listSpecies(): Promise<Pokemon[]> {
      species ??= loadSpecies().catch((err) => {
        species = null;
        throw err;
      });
      return species;
    },

    async getSprite(id: number): Promise<Buffer | null> {
      if (!Number.isInteger(id) || id <= 0 || id > 100_000) return null;
      const cached = sprites.get(id);
      if (cached) return cached;
      const stored = await read(`sprite:${id}`);
      let sprite: Buffer;
      if (stored) {
        sprite = Buffer.from(stored, 'base64');
      } else {
        const res = await fetch(`${spriteBaseUrl()}/${id}.png`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        sprite = Buffer.from(await res.arrayBuffer());
        await write(`sprite:${id}`, sprite.toString('base64'));
      }
      sprites.set(id, sprite);
      return sprite;
    },
  };
}

export type PokeApi = ReturnType<typeof createPokeApi>;
