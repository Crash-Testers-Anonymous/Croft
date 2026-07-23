/**
 * Raffle + poll persistence and queries. Split into its own repo module because the combined
 * raffle/poll feature (Tier 3 D1) is enough logic to stand alone, same rationale as counters/
 * loyalty/games.
 */
import { type Database, polls, pollVotes, raffleEntries, raffles } from '@streamtool/db';
import { and, desc, eq, not } from 'drizzle-orm';

type Raffle = typeof raffles.$inferSelect;
type RaffleEntry = typeof raffleEntries.$inferSelect;

export async function getOpenRaffle(db: Database): Promise<Raffle | null> {
  const [row] = await db.select().from(raffles).where(eq(raffles.status, 'open')).limit(1);
  return row ?? null;
}

export async function getRaffleById(db: Database, id: number): Promise<Raffle | null> {
  const [row] = await db.select().from(raffles).where(eq(raffles.id, id)).limit(1);
  return row ?? null;
}

export async function getRaffleEntries(db: Database, raffleId: number): Promise<RaffleEntry[]> {
  return db.select().from(raffleEntries).where(eq(raffleEntries.raffleId, raffleId));
}

/**
 * Atomically create a new open raffle. There can only be one open raffle at a time; if one is
 * already open, returns null. Otherwise inserts the row and returns it.
 */
export async function createRaffle(
  db: Database,
  values: Omit<
    typeof raffles.$inferInsert,
    'id' | 'status' | 'createdAt' | 'startedAt' | 'endedAt'
  >,
): Promise<Raffle | null> {
  const existing = await getOpenRaffle(db);
  if (existing) return null;
  const [row] = await db
    .insert(raffles)
    .values({ ...values, status: 'open' })
    .returning();
  return row ?? null;
}

export async function closeRaffle(db: Database, id: number): Promise<Raffle | null> {
  const [row] = await db
    .update(raffles)
    .set({ status: 'closed', endedAt: new Date() })
    .where(eq(raffles.id, id))
    .returning();
  return row ?? null;
}

export async function cancelRaffle(db: Database, id: number): Promise<Raffle | null> {
  const [row] = await db
    .update(raffles)
    .set({ status: 'cancelled', endedAt: new Date() })
    .where(eq(raffles.id, id))
    .returning();
  return row ?? null;
}

export async function addRaffleEntry(
  db: Database,
  raffleId: number,
  entry: Omit<typeof raffleEntries.$inferInsert, 'id' | 'raffleId' | 'createdAt'>,
): Promise<{ ok: boolean; error?: string }> {
  const raffle = await getRaffleById(db, raffleId);
  if (raffle?.status !== 'open') return { ok: false, error: 'No open raffle.' };

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(raffleEntries)
      .where(
        and(
          eq(raffleEntries.raffleId, raffleId),
          eq(raffleEntries.platform, entry.platform),
          eq(raffleEntries.userId, entry.userId),
        ),
      )
      .limit(1);
    if (existing) return { ok: false, error: 'Already entered.' };

    await tx.insert(raffleEntries).values({ ...entry, raffleId });
    return { ok: true };
  });
}

export async function getRafflesForHistory(db: Database, limit = 50): Promise<Raffle[]> {
  return db
    .select()
    .from(raffles)
    .where(not(eq(raffles.status, 'open')))
    .orderBy(desc(raffles.endedAt))
    .limit(limit);
}

// --- Polls ---

type Poll = typeof polls.$inferSelect;
type PollVote = typeof pollVotes.$inferSelect;

export async function getOpenPoll(db: Database): Promise<Poll | null> {
  const [row] = await db.select().from(polls).where(eq(polls.status, 'open')).limit(1);
  return row ?? null;
}

export async function getPollById(db: Database, id: number): Promise<Poll | null> {
  const [row] = await db.select().from(polls).where(eq(polls.id, id)).limit(1);
  return row ?? null;
}

export async function getPollVotes(db: Database, pollId: number): Promise<PollVote[]> {
  return db.select().from(pollVotes).where(eq(pollVotes.pollId, pollId));
}

export async function createPoll(
  db: Database,
  values: Omit<typeof polls.$inferInsert, 'id' | 'status' | 'createdAt' | 'startedAt' | 'endedAt'>,
): Promise<Poll | null> {
  const existing = await getOpenPoll(db);
  if (existing) return null;
  const [row] = await db
    .insert(polls)
    .values({ ...values, status: 'open' })
    .returning();
  return row ?? null;
}

export async function closePoll(db: Database, id: number): Promise<Poll | null> {
  const [row] = await db
    .update(polls)
    .set({ status: 'closed', endedAt: new Date() })
    .where(eq(polls.id, id))
    .returning();
  return row ?? null;
}

export async function cancelPoll(db: Database, id: number): Promise<Poll | null> {
  const [row] = await db
    .update(polls)
    .set({ status: 'cancelled', endedAt: new Date() })
    .where(eq(polls.id, id))
    .returning();
  return row ?? null;
}

export async function addPollVote(
  db: Database,
  pollId: number,
  vote: Omit<typeof pollVotes.$inferInsert, 'id' | 'pollId' | 'createdAt'>,
): Promise<{ ok: boolean; error?: string }> {
  const poll = await getPollById(db, pollId);
  if (poll?.status !== 'open') return { ok: false, error: 'No open poll.' };
  if (vote.optionIndex < 0 || vote.optionIndex >= poll.options.length) {
    return { ok: false, error: 'Invalid option.' };
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(pollVotes)
      .where(
        and(
          eq(pollVotes.pollId, pollId),
          eq(pollVotes.platform, vote.platform),
          eq(pollVotes.userId, vote.userId),
        ),
      )
      .limit(1);
    if (existing) return { ok: false, error: 'Already voted.' };

    await tx.insert(pollVotes).values({ ...vote, pollId });
    return { ok: true };
  });
}

export async function getPollsForHistory(db: Database, limit = 50): Promise<Poll[]> {
  return db
    .select()
    .from(polls)
    .where(not(eq(polls.status, 'open')))
    .orderBy(desc(polls.endedAt))
    .limit(limit);
}

/**
 * Pick N weighted winners from a raffle without replacement, returning the selected entries. An
 * entry with weight 2 is twice as likely to be picked as weight 1. If there are fewer entries than
 * requested winners, every entry wins once.
 */
export function drawWeightedWinners(entries: RaffleEntry[], count: number): RaffleEntry[] {
  const pool = entries.slice();
  const winners: RaffleEntry[] = [];
  const n = Math.min(count, pool.length);
  for (let i = 0; i < n; i++) {
    const total = pool.reduce((sum, e) => sum + e.weight, 0);
    if (total <= 0) break;
    let roll = Math.random() * total;
    let index = 0;
    for (; index < pool.length; index++) {
      roll -= pool[index].weight;
      if (roll <= 0) break;
    }
    const [winner] = pool.splice(index, 1);
    if (winner) winners.push(winner);
  }
  return winners;
}

export function computePollResults(poll: Poll, votes: PollVote[]): number[] {
  return poll.options.map((_opt: string, i: number) =>
    votes.reduce((sum, v) => sum + (v.optionIndex === i ? v.weight : 0), 0),
  );
}
