/**
 * Counters (deaths, wins, or anything else a streamer wants to track). Split out of what used to
 * be one 924-line repo.ts — see this directory's own index.ts (repo.ts) for the split rationale.
 */
import { counters, counterValues, type Database } from '@streamtool/db';
import { and, eq, sql } from 'drizzle-orm';
import { getVariable } from './variables.js';

export function listCounters(db: Database) {
  return db.select().from(counters).orderBy(counters.name);
}

export async function getCounter(db: Database, id: number) {
  const [row] = await db.select().from(counters).where(eq(counters.id, id)).limit(1);
  return row ? row : null; // ternary, not `??` — see setVariable's identical comment above
}

export async function createCounter(db: Database, name: string, resetOnGameChange: boolean) {
  const [row] = await db.insert(counters).values({ name, resetOnGameChange }).returning();
  return row;
}

export async function deleteCounter(db: Database, id: number): Promise<void> {
  await db.delete(counters).where(eq(counters.id, id)); // counter_values cascades via its FK
}

/** 'global' for a counter that doesn't scope by game, or `game:<name>` for one that does — reads
 * the same 'current_game' variable index.ts's onInboundEvent keeps updated from Twitch's
 * channel.update EventSub events. Falls back to 'global' if resetOnGameChange is on but no game
 * is known yet (fresh install, or a platform with no category concept like YouTube/TikTok). */
async function counterScopeKey(
  db: Database,
  counter: { resetOnGameChange: boolean },
): Promise<string> {
  if (!counter.resetOnGameChange) return 'global';
  const game = await getVariable(db, 'global', 'current_game');
  return typeof game === 'string' && game ? `game:${game}` : 'global';
}

/** Reads the current value for a counter's active scope — does not create a row, so a
 * never-touched counter (or one that just switched to a game with no history yet) reads as 0
 * without writing anything. */
export async function getCounterValue(db: Database, counterId: number): Promise<number> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return 0;
  const scopeKey = await counterScopeKey(db, counter);
  const [row] = await db
    .select()
    .from(counterValues)
    .where(and(eq(counterValues.counterId, counterId), eq(counterValues.scopeKey, scopeKey)))
    .limit(1);
  return row?.value ?? 0;
}

/** Returns null if the counter doesn't exist, otherwise the new value. Safe to use
 * onConflictDoUpdate here (unlike variables.setVariable) — scopeKey is NOT NULL with a default,
 * so Postgres's unique index conflicts correctly on every write. */
export async function adjustCounter(
  db: Database,
  counterId: number,
  delta: number,
): Promise<{ name: string; value: number } | null> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return null;
  const scopeKey = await counterScopeKey(db, counter);
  const [row] = await db
    .insert(counterValues)
    .values({ counterId, scopeKey, value: delta })
    .onConflictDoUpdate({
      target: [counterValues.counterId, counterValues.scopeKey],
      set: { value: sql`${counterValues.value} + ${delta}`, updatedAt: new Date() },
    })
    .returning({ value: counterValues.value });
  return { name: counter.name, value: row.value };
}

export async function resetCounter(
  db: Database,
  counterId: number,
): Promise<{ name: string; value: number } | null> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return null;
  const scopeKey = await counterScopeKey(db, counter);
  await db
    .insert(counterValues)
    .values({ counterId, scopeKey, value: 0 })
    .onConflictDoUpdate({
      target: [counterValues.counterId, counterValues.scopeKey],
      set: { value: 0, updatedAt: new Date() },
    });
  return { name: counter.name, value: 0 };
}
