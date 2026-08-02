/**
 * Read-only game-queue snapshot helper for the queue overlay's initial load. Same "core owns
 * writes, overlays only reads a self-contained summary" split as raffles.ts's getRaffleSnapshot/
 * getPollSnapshot.
 */
import { type Database, gameQueueConfig, gameQueueEntries } from '@streamtool/db';
import { asc, eq } from 'drizzle-orm';

export interface QueueEntrySnapshot {
  username: string;
  position: number;
}

export interface QueueSnapshot {
  entries: QueueEntrySnapshot[];
  maxSize: number;
}

const CONFIG_ROW_ID = 1;

export async function getQueueSnapshot(db: Database): Promise<QueueSnapshot> {
  const [config] = await db
    .select()
    .from(gameQueueConfig)
    .where(eq(gameQueueConfig.id, CONFIG_ROW_ID));
  const entries = await db.select().from(gameQueueEntries).orderBy(asc(gameQueueEntries.joinedAt));
  return {
    entries: entries.map((e, i) => ({
      username: e.displayName ?? e.username,
      position: i + 1,
    })),
    maxSize: config?.maxSize ?? 20,
  };
}
