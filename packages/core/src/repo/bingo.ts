/**
 * Bingo (#31) — a streamer-authored phrase pool (bingoPhrases) and a singleton current board
 * (bingoBoard). Split out the same way as every other domain in ./repo/ — see repo.ts's own
 * comment for the split rationale.
 */
import { bingoBoard, bingoPhrases, type Database } from '@streamtool/db';
import { eq, sql } from 'drizzle-orm';

export const BINGO_BOARD_SIZE = 5;
export const BINGO_CENTER_INDEX = 12; // 0-indexed, row 2 col 2 of a 5x5 grid
export const BINGO_SQUARES_NEEDED = BINGO_BOARD_SIZE * BINGO_BOARD_SIZE - 1; // every square but the free center

export type BingoSquare = { text: string; marked: boolean } | null;

export async function listBingoPhrases(db: Database) {
  return db.select().from(bingoPhrases);
}

export async function addBingoPhrase(db: Database, text: string) {
  const [row] = await db.insert(bingoPhrases).values({ text }).returning();
  return row;
}

export async function deleteBingoPhrase(db: Database, id: number): Promise<boolean> {
  const result = await db.delete(bingoPhrases).where(eq(bingoPhrases.id, id));
  return (result.rowCount ?? 0) > 0;
}

/**
 * Draws a fresh board: BINGO_SQUARES_NEEDED random phrases from the pool (Postgres's
 * `ORDER BY random()`, same pattern as quotes.ts's getRandomQuote — fine at the scale a phrase
 * pool ever reaches), snapshotted as plain text into the board row rather than referencing
 * bingoPhrases live, so editing/deleting a phrase afterward never changes a board already in
 * play. Returns null (does not touch the board) if the pool doesn't have enough phrases yet —
 * a partial/repeated-phrase board would be a worse experience than a clear "add more phrases"
 * message. Overwrites the singleton row (creates it on the very first draw).
 */
export async function drawBingoBoard(db: Database): Promise<BingoSquare[] | null> {
  const phrases = await db
    .select()
    .from(bingoPhrases)
    .orderBy(sql`random()`)
    .limit(BINGO_SQUARES_NEEDED);
  if (phrases.length < BINGO_SQUARES_NEEDED) return null;

  const squares: BingoSquare[] = [];
  let phraseIndex = 0;
  for (let i = 0; i < BINGO_BOARD_SIZE * BINGO_BOARD_SIZE; i++) {
    if (i === BINGO_CENTER_INDEX) {
      squares.push(null);
      continue;
    }
    squares.push({ text: phrases[phraseIndex].text, marked: false });
    phraseIndex++;
  }

  const [existing] = await db.select({ id: bingoBoard.id }).from(bingoBoard).limit(1);
  if (existing) {
    await db
      .update(bingoBoard)
      .set({ squares, createdAt: new Date() })
      .where(eq(bingoBoard.id, existing.id));
  } else {
    await db.insert(bingoBoard).values({ squares });
  }
  return squares;
}

export async function getBingoBoard(db: Database): Promise<BingoSquare[] | null> {
  const [row] = await db.select().from(bingoBoard).limit(1);
  return row?.squares ?? null;
}

/** Marks square `index` (0-indexed) as hit. Returns the updated board, or null if there's no
 * active board yet (start one with game.bingo_new first) or the index is the free center
 * (nothing to mark — it's always already "hit"). */
export async function markBingoSquare(db: Database, index: number): Promise<BingoSquare[] | null> {
  const [row] = await db.select().from(bingoBoard).limit(1);
  if (!row) return null;
  const squares = [...row.squares];
  const square = squares[index];
  if (!square) return squares; // free center or out of range — no-op, caller already validated range
  squares[index] = { ...square, marked: true };
  await db.update(bingoBoard).set({ squares }).where(eq(bingoBoard.id, row.id));
  return squares;
}
