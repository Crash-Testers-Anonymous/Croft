/** When a wild Pokemon appears and when it flees. */
import type { Database, Pokemon } from '@streamtool/db';
import { createPokeApi, dbPokeCache, type PokeApi, streamSessions } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import * as repo from '../repo.js';
import { pushOverlay } from './screen.js';

const log = createLogger('core').child({ module: 'catch' });

export interface CatchDeps {
  db: Database;
  publisher: Redis;
}

type Species = Pick<PokeApi, 'listSpecies'>;

let shared: PokeApi | null = null;
export const pokeApi = (db: Database): PokeApi => {
  shared ??= createPokeApi(dbPokeCache(db));
  return shared;
};

/** Releases a random Pokemon. Null when one is already out or none qualifies. */
export async function spawnRandom(
  deps: CatchDeps,
  api: Species = pokeApi(deps.db),
  now = new Date(),
): Promise<repo.CatchSpawn | null> {
  const settings = await repo.getScreenSettings(deps.db, 'catch');
  const pool: Pokemon[] = (await api.listSpecies()).filter((p) => p.id <= settings.maxDexId);
  const pick = pool[Math.floor(Math.random() * pool.length)];
  if (!pick) return null;
  const spawn = await repo.spawnPokemon(deps.db, pick, settings.durationSeconds, now);
  if (spawn) {
    await pushOverlay(deps.publisher, 'catch', 'catch.spawn', {
      spawnId: spawn.id,
      pokemon: { id: spawn.pokemonId, name: spawn.name },
      expiresAt: spawn.expiresAt.toISOString(),
    });
  }
  return spawn;
}

async function isLive(db: Database): Promise<boolean> {
  const rows = await db
    .select({ id: streamSessions.id })
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .limit(1);
  return rows.length > 0;
}

/** One turn of the catch loop. Everything it needs is in Postgres, so a restart changes nothing. */
export async function catchTick(deps: CatchDeps, api?: Species, now = new Date()): Promise<void> {
  for (const spawn of await repo.expireSpawns(deps.db, now)) {
    await pushOverlay(deps.publisher, 'catch', 'catch.flee', { spawnId: spawn.id });
  }
  const settings = await repo.getScreenSettings(deps.db, 'catch');
  if (!settings.enabled || !settings.autoSpawn) return;
  if (settings.onlyWhileLive && !(await isLive(deps.db))) return;
  const last = await repo.getLastSpawn(deps.db);
  if (last && now.getTime() - last.spawnedAt.getTime() < settings.intervalMinutes * 60_000) return;
  await spawnRandom(deps, api, now);
}

export function startCatchLoop(deps: CatchDeps, everyMs = 5_000): NodeJS.Timeout {
  let running = false;
  return setInterval(() => {
    if (running) return;
    running = true;
    catchTick(deps)
      .catch((err) => log.error('catch loop failed', { error: err }))
      .finally(() => {
        running = false;
      });
  }, everyMs);
}
