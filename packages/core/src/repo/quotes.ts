/**
 * Quotes. Split out of what used to be one 924-line repo.ts — see this directory's own index.ts
 * (repo.ts) for the split rationale.
 */
import { type Database, quotes } from '@streamtool/db';
import { eq, sql } from 'drizzle-orm';

export async function addQuote(
  db: Database,
  text: string,
  addedBy: string | null,
): Promise<{ id: number; text: string }> {
  const [row] = await db.insert(quotes).values({ text, addedBy }).returning();
  return { id: row.id, text: row.text };
}

export async function getQuoteById(
  db: Database,
  id: number,
): Promise<{ id: number; text: string } | null> {
  const [row] = await db.select().from(quotes).where(eq(quotes.id, id)).limit(1);
  return row ? { id: row.id, text: row.text } : null;
}

/** Postgres's `ORDER BY random()` — fine at the scale a single-streamer quote list ever reaches
 * (hundreds, not millions, of rows), and needs no separate count-then-pick round trip. */
export async function getRandomQuote(db: Database): Promise<{ id: number; text: string } | null> {
  const [row] = await db.select().from(quotes).orderBy(sql`random()`).limit(1);
  return row ? { id: row.id, text: row.text } : null;
}

export async function deleteQuote(db: Database, id: number): Promise<boolean> {
  const result = await db.delete(quotes).where(eq(quotes.id, id));
  return (result.rowCount ?? 0) > 0;
}
