/** A connector's answer to one title push (STREAM-20), shown on the dashboard's Stream page. */
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import { streamTitleResults } from './schema.js';

export interface TitleOutcome {
  status: 'ok' | 'failed' | 'unsupported';
  detail?: string;
  data?: Record<string, unknown>;
}

export async function finishTitleResult(
  db: Database,
  batchId: string,
  platform: string,
  outcome: TitleOutcome,
): Promise<void> {
  await db
    .update(streamTitleResults)
    .set({
      status: outcome.status,
      detail: outcome.detail?.slice(0, 500) ?? null,
      data: outcome.data ?? null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(streamTitleResults.batchId, batchId), eq(streamTitleResults.platform, platform)));
}
