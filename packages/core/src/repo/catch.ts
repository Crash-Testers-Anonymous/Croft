/**
 * Catching game: the one wild Pokemon, throws and the Pokedex. A throw is one transaction that
 * locks the spawn row, so two viewers cannot catch the same Pokemon and a ball is only paid for
 * when it was really thrown at something.
 */
import {
  catchSpawns,
  type Database,
  notHidden,
  type Pokemon,
  pokedexEntries,
} from '@streamtool/db';
import { and, asc, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { spendLoyaltyPoints } from './loyalty.js';
import type { Viewer } from './screen.js';

export type CatchSpawn = typeof catchSpawns.$inferSelect;

const openAt = (now: Date) => and(eq(catchSpawns.status, 'open'), gt(catchSpawns.expiresAt, now));

export async function getOpenSpawn(db: Database, now = new Date()): Promise<CatchSpawn | null> {
  const [row] = await db.select().from(catchSpawns).where(openAt(now));
  return row ?? null;
}

export async function getLastSpawn(db: Database): Promise<CatchSpawn | null> {
  const [row] = await db.select().from(catchSpawns).orderBy(desc(catchSpawns.spawnedAt)).limit(1);
  return row ?? null;
}

/** Marks Pokemon whose time is up as fled and returns them. */
export async function expireSpawns(db: Database, now = new Date()): Promise<CatchSpawn[]> {
  return db
    .update(catchSpawns)
    .set({ status: 'fled' })
    .where(and(eq(catchSpawns.status, 'open'), lte(catchSpawns.expiresAt, now)))
    .returning();
}

/** Null when one is already out. */
export async function spawnPokemon(
  db: Database,
  pokemon: Pokemon,
  durationSeconds: number,
  now = new Date(),
): Promise<CatchSpawn | null> {
  await expireSpawns(db, now);
  const [row] = await db
    .insert(catchSpawns)
    .values({
      pokemonId: pokemon.id,
      name: pokemon.name,
      spawnedAt: now,
      expiresAt: new Date(now.getTime() + durationSeconds * 1000),
    })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

export type ThrowResult =
  | { status: 'none' | 'limit' | 'poor' }
  | { status: 'escaped' | 'caught'; spawn: CatchSpawn };

export async function throwBall(
  db: Database,
  viewer: Viewer,
  ball: { cost: number; rate: number },
  maxThrows: number,
  now = new Date(),
  random: () => number = Math.random,
): Promise<ThrowResult> {
  return db.transaction(async (tx) => {
    const [spawn] = await tx.select().from(catchSpawns).where(openAt(now)).for('update');
    if (!spawn) return { status: 'none' };

    const key = `${viewer.platform}:${viewer.userId}`;
    const thrown = spawn.throws[key] ?? 0;
    if (thrown >= maxThrows) return { status: 'limit' };
    const paid = await spendLoyaltyPoints(
      tx as unknown as Database,
      viewer.platform,
      viewer.userId,
      ball.cost,
      'catch',
    );
    if (!paid) return { status: 'poor' };

    const caught = random() < ball.rate;
    await tx
      .update(catchSpawns)
      .set({
        throws: { ...spawn.throws, [key]: thrown + 1 },
        ...(caught ? { status: 'caught', caughtBy: viewer.displayName || viewer.username } : {}),
      })
      .where(eq(catchSpawns.id, spawn.id));
    if (!caught) return { status: 'escaped', spawn };

    await tx
      .insert(pokedexEntries)
      .values({
        platform: viewer.platform,
        userId: viewer.userId,
        username: viewer.username,
        displayName: viewer.displayName ?? '',
        pokemonId: spawn.pokemonId,
        name: spawn.name,
      })
      .onConflictDoUpdate({
        target: [pokedexEntries.platform, pokedexEntries.userId, pokedexEntries.pokemonId],
        set: {
          count: sql`${pokedexEntries.count} + 1`,
          username: viewer.username,
          displayName: viewer.displayName ?? '',
        },
      });
    return { status: 'caught', spawn };
  });
}

export async function getPokedex(db: Database, platform: string, userId: string) {
  return db
    .select()
    .from(pokedexEntries)
    .where(and(eq(pokedexEntries.platform, platform), eq(pokedexEntries.userId, userId)))
    .orderBy(asc(pokedexEntries.pokemonId));
}

/** Viewers ranked by how many different species they have caught. */
export async function topCatchers(db: Database, limit = 20) {
  const species = sql<number>`count(*)::int`;
  return db
    .select({
      platform: pokedexEntries.platform,
      userId: pokedexEntries.userId,
      name: sql<string>`coalesce(nullif(max(${pokedexEntries.displayName}), ''), max(${pokedexEntries.username}))`,
      species,
      total: sql<number>`sum(${pokedexEntries.count})::int`,
    })
    .from(pokedexEntries)
    .where(notHidden(pokedexEntries))
    .groupBy(pokedexEntries.platform, pokedexEntries.userId)
    .orderBy(desc(species))
    .limit(limit);
}
