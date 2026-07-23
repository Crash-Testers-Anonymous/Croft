/**
 * Read-only raffle/poll snapshot helpers for overlay initial loads. core owns writes; overlays
 * only reads self-contained per-overlay summaries here.
 */
import { type Database, polls, pollVotes, raffleEntries, raffles } from '@streamtool/db';
import { eq } from 'drizzle-orm';

export interface RaffleSnapshot {
  id: number;
  name: string;
  status: string;
  winnerCount: number;
  entryCost: number | null;
  endsAt: string | null;
  entryCount: number;
}

export async function getRaffleSnapshot(db: Database): Promise<RaffleSnapshot | null> {
  const [raffle] = await db.select().from(raffles).where(eq(raffles.status, 'open')).limit(1);
  if (!raffle) return null;
  const entries = await db
    .select({ count: sql`count(*)`.mapWith(Number) })
    .from(raffleEntries)
    .where(eq(raffleEntries.raffleId, raffle.id));
  return {
    id: raffle.id,
    name: raffle.name,
    status: raffle.status,
    winnerCount: raffle.winnerCount,
    entryCost: raffle.entryCost,
    endsAt: raffle.endsAt?.toISOString() ?? null,
    entryCount: entries[0]?.count ?? 0,
  };
}

import { sql } from 'drizzle-orm';

export interface PollSnapshot {
  id: number;
  question: string;
  options: string[];
  status: string;
  endsAt: string | null;
  votes: number[];
}

export async function getPollSnapshot(db: Database): Promise<PollSnapshot | null> {
  const [poll] = await db.select().from(polls).where(eq(polls.status, 'open')).limit(1);
  if (!poll) return null;
  const votes = await db.select().from(pollVotes).where(eq(pollVotes.pollId, poll.id));
  const totals = poll.options.map((_opt, i) =>
    votes.reduce((sum, v) => sum + (v.optionIndex === i ? v.weight : 0), 0),
  );
  return {
    id: poll.id,
    question: poll.question,
    options: poll.options,
    status: poll.status,
    endsAt: poll.endsAt?.toISOString() ?? null,
    votes: totals,
  };
}
