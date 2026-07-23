/**
 * Read-only bingo board snapshot for the bingo overlay's initial page load (before any
 * bingo.mark/bingo.win push arrives) — same pattern as counters.ts's getCounterSnapshot. core
 * (packages/core/src/repo/bingo.ts) owns writes; this only ever reads.
 */
import type { Database } from '@streamtool/db';
import { bingoBoard } from '@streamtool/db';

export interface BingoBoardSnapshot {
  squares: Array<{ text: string; marked: boolean } | null>;
}

export async function getBingoBoardSnapshot(db: Database): Promise<BingoBoardSnapshot | null> {
  const [row] = await db.select().from(bingoBoard).limit(1);
  return row ? { squares: row.squares } : null;
}
