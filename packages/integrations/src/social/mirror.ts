/**
 * The Discord mirror (STREAM-40): lines are queued in Postgres and sent in batches, so a busy
 * chat stays inside Discord's rate limits and nothing is lost on a restart.
 */
import { type Database, schema } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { and, asc, count, eq, gt, inArray, isNull, lt } from 'drizzle-orm';
import type { LoadedIntegration } from '../registry.js';
import { formatLine } from './mirror-format.js';

const log = createLogger('integrations').child({ module: 'discord-mirror' });
const table = schema.discordMirrorLines;

const DISCORD_LIMIT = 2000;
export const MAX_QUEUED = 1000;
const STALE_MS = 10 * 60_000;
const DEDUPE_MS = 30_000;
const KEEP_SENT_MS = 60 * 60_000;
const RETRY_MS = 30_000;

/** Where to send, or null while the mirror is off (no channel chosen, or Discord disabled). */
export function mirrorTarget(
  discord: LoadedIntegration | undefined,
): { channelId: string } | { webhook: string } | null {
  if (!discord?.enabled) return null;
  const { mirrorChannelId, mirrorWebhook } = discord.configRef;
  if (mirrorChannelId) return { channelId: String(mirrorChannelId) };
  if (mirrorWebhook) return { webhook: String(mirrorWebhook) };
  return null;
}

export async function enqueue(db: Database, event: StreamEvent, now = new Date()): Promise<void> {
  // A backlog replayed after an outage is history, not something mods can act on.
  if (now.getTime() - Date.parse(event.timestamp) > STALE_MS) return;
  const formatted = formatLine(event);
  if (!formatted) return;
  const { line, dedupeKey } = formatted;
  if (dedupeKey) {
    const [same] = await db
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          eq(table.dedupeKey, dedupeKey),
          gt(table.createdAt, new Date(now.getTime() - DEDUPE_MS)),
        ),
      )
      .limit(1);
    if (same) return;
  }
  await db
    .insert(table)
    .values({ eventId: event.id.slice(0, 64), dedupeKey, line, createdAt: now })
    .onConflictDoNothing();
}

export function createMirror(db: Database, discord: () => LoadedIntegration | undefined) {
  let waitUntil = 0;

  return {
    async add(event: StreamEvent, now = new Date()) {
      if (mirrorTarget(discord())) await enqueue(db, event, now);
    },

    /** Sends at most one message. */
    async flush(now = new Date()): Promise<void> {
      const at = now.getTime();
      await db.delete(table).where(lt(table.sentAt, new Date(at - KEEP_SENT_MS)));
      // Lines left over from while the mirror was off or Discord was down.
      await db
        .delete(table)
        .where(and(isNull(table.sentAt), lt(table.createdAt, new Date(at - STALE_MS))));

      const integration = discord();
      const target = mirrorTarget(integration);
      if (!target || !integration?.instance.handleCommand || at < waitUntil) return;

      const [queued] = await db.select({ n: count() }).from(table).where(isNull(table.sentAt));
      const skipped = Math.max(0, (queued?.n ?? 0) - MAX_QUEUED);
      if (skipped) {
        const oldest = db
          .select({ id: table.id })
          .from(table)
          .where(isNull(table.sentAt))
          .orderBy(asc(table.id))
          .limit(skipped);
        await db.delete(table).where(and(inArray(table.id, oldest), isNull(table.sentAt)));
      }

      const rows = await db
        .select()
        .from(table)
        .where(isNull(table.sentAt))
        .orderBy(asc(table.id))
        .limit(100);
      let message = skipped ? `_${skipped} older lines skipped_` : '';
      const ids: number[] = [];
      for (const row of rows) {
        const next = message ? `${message}\n${row.line}` : row.line;
        if (next.length > DISCORD_LIMIT) break;
        message = next;
        ids.push(row.id);
      }
      if (!ids.length) return;

      const result = await integration.instance.handleCommand('discord.send', {
        ...target,
        message,
        mirror: true,
      });
      if (result.ok) {
        await db
          .update(table)
          .set({ sentAt: now })
          .where(and(inArray(table.id, ids), isNull(table.sentAt)));
        return;
      }
      const retryAfter = Number((result.output as { retryAfterMs?: number })?.retryAfterMs);
      waitUntil = at + (retryAfter > 0 ? retryAfter : RETRY_MS);
      log.warn('mirror send failed, will retry', { error: result.error });
    },
  };
}
