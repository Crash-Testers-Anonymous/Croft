/**
 * The Discord mirror (STREAM-40): lines are queued in Postgres and sent in batches, so a busy
 * chat stays inside Discord's rate limits and nothing is lost on a restart. add() and flush()
 * must not run at the same time (runtime.ts puts both in one queue).
 */
import { type Database, schema } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import type { LoadedIntegration } from '../registry.js';
import { formatLine, moderatorName, platformTag } from './mirror-format.js';

const log = createLogger('integrations').child({ module: 'discord-mirror' });
const table = schema.discordMirrorLines;

const DISCORD_LIMIT = 2000;
export const MAX_QUEUED = 1000;
/** An unsent line this old is no use to a moderator: it is counted, not sent. */
const STALE_MS = 10 * 60_000;
const DEDUPE_MS = 30_000;
/** How long a sent line can still be edited. */
const KEEP_MS = 24 * 60 * 60_000;
const RETRY_MS = 30_000;
const REMOVED = '[removed by a moderator]';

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

/** "[Twitch] **name:** " of a chat line. */
const chatPrefix = (line: string) => line.slice(0, line.indexOf(':** ') + 4);

async function insert(
  db: Database,
  event: StreamEvent,
  values: Omit<typeof table.$inferInsert, 'eventId' | 'platform' | 'createdAt'>,
  createdAt: Date,
): Promise<void> {
  await db
    .insert(table)
    .values({ ...values, eventId: event.id.slice(0, 64), platform: event.platform, createdAt })
    .onConflictDoNothing();
}

/** An unsent line is dropped; a sent one is edited. */
async function removeMessage(db: Database, event: StreamEvent, at: Date): Promise<void> {
  const id = event.data.messageId ?? event.data.deletedMessageId;
  const [row] = id
    ? await db
        .select()
        .from(table)
        .where(and(eq(table.platform, event.platform), eq(table.messageId, String(id))))
        .limit(1)
    : [];
  let author = '';
  if (row) {
    const prefix = chatPrefix(row.line);
    author = prefix.slice(prefix.indexOf('**'), -4);
    if (row.sentAt) {
      await db
        .update(table)
        .set({ line: `${prefix}${REMOVED}`, editPending: true })
        .where(eq(table.id, row.id));
    } else {
      await db.delete(table).where(eq(table.id, row.id));
    }
  }
  const by = moderatorName(event.data);
  const what = author ? `a message from ${author}** was removed` : 'a message was deleted';
  const line = `🗑️ ${platformTag(event.platform)} ${what}${by ? ` by **${by}**` : ''}`;
  await insert(db, event, { line }, at);
}

export async function enqueue(db: Database, event: StreamEvent, now = new Date()): Promise<void> {
  if (event.platform === 'discord') return;
  // Old events (replayed after an outage) keep their own time, so they count as skipped.
  const at = new Date(Math.min(now.getTime(), Date.parse(event.timestamp) || now.getTime()));
  if (now.getTime() - at.getTime() > KEEP_MS) return;
  if (event.type === 'message.delete') return removeMessage(db, event, at);

  const formatted = formatLine(event);
  if (!formatted) return;
  const { line, dedupeKey, chat } = formatted;
  if (dedupeKey) {
    // Whatever this person had written until then and is waiting is not sent.
    const { userId, username } = event.source;
    const theirs = [
      ...(userId ? [eq(table.userId, userId)] : []),
      ...(username ? [eq(table.username, username.toLowerCase())] : []),
    ];
    if (theirs.length) {
      await db
        .delete(table)
        .where(
          and(
            eq(table.platform, event.platform),
            isNull(table.sentAt),
            lte(table.createdAt, at),
            or(...theirs),
          ),
        );
    }
    const [same] = await db
      .select()
      .from(table)
      .where(
        and(
          eq(table.dedupeKey, dedupeKey),
          gt(table.createdAt, new Date(at.getTime() - DEDUPE_MS)),
        ),
      )
      .limit(1);
    if (same) {
      // The second report of one action may be the one that knows the moderator.
      if (moderatorName(event.data) && !same.line.includes(' by **')) {
        await db
          .update(table)
          .set({ line, editPending: same.sentAt !== null })
          .where(eq(table.id, same.id));
      }
      return;
    }
  }
  await insert(db, event, { line, dedupeKey, ...chat }, at);
}

interface SendOutput {
  id?: string;
  retryAfterMs?: number;
  /** Discord will never accept this request: sending it again is no use. */
  refused?: boolean;
}

export function createMirror(db: Database, discord: () => LoadedIntegration | undefined) {
  let waitUntil = 0;
  let editedLast = false;

  async function send(
    integration: LoadedIntegration,
    payload: Record<string, unknown>,
    at: number,
  ) {
    const result = await integration.instance.handleCommand?.('discord.send', {
      ...payload,
      mirror: true,
    });
    const output = (result?.output ?? {}) as SendOutput;
    if (!result?.ok && !output.refused) {
      const retryAfter = Number(output.retryAfterMs);
      waitUntil = at + (retryAfter > 0 ? retryAfter : RETRY_MS);
      log.warn('mirror send failed, will retry', { error: result?.error });
    }
    return { ok: result?.ok === true, ...output };
  }

  /** Rewrites one already sent message from its lines. */
  async function edit(
    integration: LoadedIntegration,
    target: Record<string, string>,
    messageId: string,
    at: number,
  ) {
    const rows = await db
      .select()
      .from(table)
      .where(eq(table.discordMessageId, messageId))
      .orderBy(asc(table.id));
    const message = rows
      .map((r) => r.line)
      .join('\n')
      .slice(0, DISCORD_LIMIT);
    const result = await send(integration, { ...target, message, editMessageId: messageId }, at);
    if (result.ok || result.refused) {
      await db
        .update(table)
        .set({ editPending: false })
        .where(eq(table.discordMessageId, messageId));
    }
  }

  return {
    async add(event: StreamEvent, now = new Date()) {
      if (mirrorTarget(discord())) await enqueue(db, event, now);
    },

    /** Sends or edits at most one message. */
    async flush(now = new Date()): Promise<void> {
      const at = now.getTime();
      await db.delete(table).where(lt(table.createdAt, new Date(at - KEEP_MS)));
      const integration = discord();
      const target = mirrorTarget(integration);
      if (!target) {
        // Switched off: what was waiting is not sent later.
        await db.delete(table).where(isNull(table.sentAt));
        return;
      }
      if (!integration?.instance.handleCommand || at < waitUntil) return;

      const [changed] = await db
        .select({ messageId: table.discordMessageId })
        .from(table)
        .where(and(eq(table.editPending, true), isNotNull(table.discordMessageId)))
        .limit(1);
      if (changed?.messageId && !editedLast) {
        editedLast = true;
        return edit(integration, target, changed.messageId, at);
      }
      editedLast = false;

      const waiting = await db
        .select()
        .from(table)
        .where(isNull(table.sentAt))
        .orderBy(asc(table.id));
      const fresh = waiting.filter((r) => r.createdAt.getTime() >= at - STALE_MS);
      const rows = fresh.slice(-MAX_QUEUED);
      // Forgotten only once the note about them has arrived.
      const dropped = waiting.filter((r) => !rows.includes(r)).map((r) => r.id);
      const note = dropped.length ? `_${dropped.length} older lines skipped_` : '';

      // A line from a refused message goes alone, to find the one Discord will not take.
      const alone = (rows[0]?.refusals ?? 0) > 0;
      let message = note;
      const ids: number[] = [];
      for (const row of alone ? rows.slice(0, 1) : rows) {
        if (!alone && row.refusals > 0) break;
        const next = message ? `${message}\n${row.line}` : row.line;
        if (next.length > DISCORD_LIMIT) break;
        message = next;
        ids.push(row.id);
      }
      if (!message) return;

      const result = await send(integration, { ...target, message }, at);
      if (result.refused) {
        if (ids.length > 1) {
          await db.update(table).set({ refusals: 1 }).where(inArray(table.id, ids));
        } else if (ids.length === 1) {
          log.warn('Discord refused a mirrored line, dropping it');
          await db.delete(table).where(inArray(table.id, ids));
        }
        return;
      }
      if (!result.ok) return;
      if (dropped.length) await db.delete(table).where(inArray(table.id, dropped));
      if (!ids.length) return;
      // The note is part of the message, so it survives a later edit.
      if (note && rows[0]) {
        await db
          .update(table)
          .set({ line: `${note}\n${rows[0].line}` })
          .where(eq(table.id, rows[0].id));
      }
      await db
        .update(table)
        .set({ sentAt: now, discordMessageId: result.id ?? null })
        .where(inArray(table.id, ids));
    },
  };
}
