/**
 * Variables (used by variable.get / variable.set action steps). Split out of what used to be
 * one 924-line repo.ts — see this directory's own index.ts (repo.ts) for the split rationale.
 */
import { type Database, variables } from '@streamtool/db';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';

export async function getVariable(
  db: Database,
  scope: 'global' | 'user',
  key: string,
  userId?: string,
): Promise<unknown> {
  const [row] = await db
    .select()
    .from(variables)
    .where(
      and(
        eq(variables.scope, scope),
        eq(variables.key, key),
        userId ? eq(variables.userId, userId) : isNull(variables.userId),
      ),
    )
    // Newest first — belt-and-suspenders against any duplicate row a pre-fix setVariable already
    // wrote (see setVariable's comment above); with the fix, there should only ever be one match.
    .orderBy(desc(variables.updatedAt))
    .limit(1);
  return row?.value;
}

export async function setVariable(
  db: Database,
  scope: 'global' | 'user',
  key: string,
  value: unknown,
  userId?: string,
  /** When the value became so, for one that comes from an event. */
  at = new Date(),
): Promise<void> {
  // Explicit update-then-insert, not `.onConflictDoUpdate` — Postgres unique indexes treat every
  // NULL as distinct from every other NULL, so a global-scope row (userId IS NULL) never conflicts
  // with itself on a second write; onConflictDoUpdate would silently insert a duplicate row every
  // time instead of updating (found live via !alerts toggling alerts_enabled back and forth).
  // Matches getVariable's own WHERE shape above, so what this writes is exactly what that reads.
  const matchClause = and(
    eq(variables.scope, scope),
    eq(variables.key, key),
    userId ? eq(variables.userId, userId) : isNull(variables.userId),
  );
  const [updated] = await db
    .update(variables)
    .set({ value, updatedAt: at })
    .where(matchClause)
    .returning({ id: variables.id });
  if (updated) return;
  await db.insert(variables).values({ scope, key, userId, value, updatedAt: at });
}

/** Sets a global variable that follows events, unless a newer event has set it already. */
export async function setFromEvent(
  db: Database,
  key: string,
  value: unknown,
  at: Date,
): Promise<void> {
  if (!(await changedSince(db, key, at)))
    await setVariable(db, 'global', key, value, undefined, at);
}

export async function changedSince(db: Database, key: string, at: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: variables.id })
    .from(variables)
    .where(and(eq(variables.scope, 'global'), eq(variables.key, key), gt(variables.updatedAt, at)))
    .limit(1);
  return !!row;
}

/** Listing is dashboard-only (browsing/editing all variables) — action steps only ever fetch by key. */
export function listVariables(db: Database) {
  return db.select().from(variables).orderBy(variables.scope, variables.key);
}

export async function deleteVariable(db: Database, id: number): Promise<void> {
  await db.delete(variables).where(eq(variables.id, id));
}
