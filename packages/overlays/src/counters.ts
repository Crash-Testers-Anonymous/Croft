/**
 * Read-only counter snapshot for the counter overlay's initial page load (before any
 * counter.update push arrives) — mirrors tip-cup.ts's pattern of the overlays service reading
 * shared tables directly rather than round-tripping through core's REST API. core
 * (packages/core/src/repo.ts) owns writes; this only ever reads.
 */

import type { Database } from '@streamtool/db';
import { counters, counterValues, variables } from '@streamtool/db';
import { and, eq, isNull } from 'drizzle-orm';

export interface CounterSnapshot {
  id: number;
  name: string;
  value: number;
}

async function currentScopeKey(db: Database, resetOnGameChange: boolean): Promise<string> {
  if (!resetOnGameChange) return 'global';
  const [row] = await db
    .select()
    .from(variables)
    .where(
      and(
        eq(variables.scope, 'global'),
        eq(variables.key, 'current_game'),
        isNull(variables.userId),
      ),
    )
    .limit(1);
  const game = row?.value;
  return typeof game === 'string' && game ? `game:${game}` : 'global';
}

export async function getCounterSnapshot(
  db: Database,
  counterId: number,
): Promise<CounterSnapshot | null> {
  const [counter] = await db.select().from(counters).where(eq(counters.id, counterId)).limit(1);
  if (!counter) return null;
  const scopeKey = await currentScopeKey(db, counter.resetOnGameChange);
  const [row] = await db
    .select()
    .from(counterValues)
    .where(and(eq(counterValues.counterId, counterId), eq(counterValues.scopeKey, scopeKey)))
    .limit(1);
  return { id: counter.id, name: counter.name, value: row?.value ?? 0 };
}
