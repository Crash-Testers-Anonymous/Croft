/**
 * Storage for the highlight overlay, the Q&A list, own chat badges and the pixel canvas. See
 * ../chat-features.ts for the rules on top.
 */
import {
  actionSteps,
  actions,
  chatBadgeGrants,
  chatBadges,
  chatRecent,
  chatRemoved,
  type Database,
  highlightState,
  overlaySettings,
  pixelCanvas,
  qnaQuestions,
} from '@streamtool/db';
import type { CanvasSize, ChatRemoval, Pixel, StreamEvent } from '@streamtool/shared';
import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';

export const RECENT_MAX = 200;
export const RECENT_MAX_AGE_MS = 2 * 60 * 60_000;
export const QUESTIONS_MAX = 100;
export const QUESTIONS_PER_USER = 3;
/** On the list: still to answer, on screen, or refused by automod. */
const OPEN = ['queued', 'showing', 'blocked'];
/** How long a removal is remembered, so a reply to an old message cannot bring it back. */
export const REMOVED_KEEP_MS = 24 * 60 * 60_000;

export type RecentMessage = typeof chatRecent.$inferSelect;
export type Question = typeof qnaQuestions.$inferSelect;
export type Highlight = typeof highlightState.$inferSelect;

export interface ChatLine {
  platform: string;
  messageId: string | null;
  userId: string;
  username: string;
  displayName: string;
  content: string;
}

/** The stored settings of one overlay (see overlays' OVERLAY_SETTINGS); {} when never saved. */
export async function storedOverlaySettings(
  db: Database,
  overlay: string,
): Promise<Record<string, unknown>> {
  const [row] = await db.select().from(overlaySettings).where(eq(overlaySettings.overlay, overlay));
  return row?.settings ?? {};
}

// --- Recent chat ---

// Pruning happens on the next message, so reads check the age as well: a quiet chat gives out
// nothing older than the limit.
const oldest = () => new Date(Date.now() - RECENT_MAX_AGE_MS);
const fresh = () => gte(chatRecent.createdAt, oldest());

export type NewChatLine = ChatLine & { userLevel: string; createdAt?: Date };

export async function recordChatMessage(db: Database, ...lines: NewChatLine[]): Promise<void> {
  if (lines.length === 0) return;
  const rows = await db.insert(chatRecent).values(lines).returning({ id: chatRecent.id });
  const newest = Math.max(...rows.map((row) => row.id));
  await db
    .delete(chatRecent)
    .where(or(lt(chatRecent.id, newest - RECENT_MAX + 1), lt(chatRecent.createdAt, oldest())));
}

export async function listRecent(db: Database, limit = 50): Promise<RecentMessage[]> {
  return db.select().from(chatRecent).where(fresh()).orderBy(desc(chatRecent.id)).limit(limit);
}

export async function getRecent(db: Database, id: number): Promise<RecentMessage | null> {
  const [row] = await db
    .select()
    .from(chatRecent)
    .where(and(eq(chatRecent.id, id), fresh()));
  return row ? row : null;
}

export async function findRecentByMessageId(
  db: Database,
  platform: string,
  messageId: string,
): Promise<RecentMessage | null> {
  const [row] = await db
    .select()
    .from(chatRecent)
    .where(and(eq(chatRecent.platform, platform), eq(chatRecent.messageId, messageId), fresh()))
    .limit(1);
  return row ? row : null;
}

export async function latestByUser(
  db: Database,
  platform: string,
  name: string,
): Promise<RecentMessage | null> {
  // YouTube display names are often handles, written with or without the "@".
  const wanted = name.replace(/^@/, '').toLowerCase();
  const [row] = await db
    .select()
    .from(chatRecent)
    .where(
      and(
        eq(chatRecent.platform, platform),
        fresh(),
        or(
          sql`lower(${chatRecent.username}) = ${wanted}`,
          sql`ltrim(lower(${chatRecent.displayName}), '@') = ${wanted}`,
        ),
      ),
    )
    .orderBy(desc(chatRecent.id))
    .limit(1);
  return row ? row : null;
}

// --- Moderation ---

/**
 * Removes what a moderator removed from chat, everywhere it could be shown again, and remembers
 * it. `/clear` only clears what is on screen: questions still waiting are kept.
 */
export async function applyRemoval(
  db: Database,
  removal: ChatRemoval,
  /** When it was removed; what was written later stays. */
  at = new Date(),
  /** The event comes late, so there may be newer questions and highlights too. */
  late = false,
): Promise<{ highlightHidden: boolean; questionsRemoved: number }> {
  const { platform, messageId, userId, all } = removal;
  // Every ChatRemoval names a message, a viewer or "all"; anything else matches nothing.
  const match = (table: typeof chatRecent | typeof qnaQuestions | typeof highlightState) => {
    const onPlatform = eq(table.platform, platform);
    if (messageId) return and(onPlatform, eq(table.messageId, messageId));
    const older =
      table === chatRecent
        ? lte(chatRecent.createdAt, at)
        : !late
          ? undefined
          : table === qnaQuestions
            ? lte(qnaQuestions.createdAt, at)
            : lte(highlightState.shownAt, at);
    if (userId) return and(onPlatform, eq(table.userId, userId), older);
    return all ? and(onPlatform, older) : sql`false`;
  };
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(chatRecent)
      .where(match(chatRecent))
      .returning({ messageId: chatRecent.messageId });
    const hidden = await tx
      .delete(highlightState)
      .where(match(highlightState))
      .returning({ id: highlightState.id });
    let questionsRemoved = 0;
    if (messageId || userId) {
      const rows = await tx
        .delete(qnaQuestions)
        .where(match(qnaQuestions))
        .returning({ id: qnaQuestions.id });
      questionsRemoved = rows.length;
    } else if (hidden.length > 0) {
      // The one on screen went with the screen; it is not "on screen" any more.
      await tx
        .update(qnaQuestions)
        .set({ status: 'done' })
        .where(and(eq(qnaQuestions.platform, platform), eq(qnaQuestions.status, 'showing')));
    }
    const ids = new Set(gone.map((row) => row.messageId).concat(messageId ?? null));
    const remembered = [...ids].flatMap((ref) => (ref ? [{ platform, kind: 'message', ref }] : []));
    if (!messageId && userId) remembered.push({ platform, kind: 'user', ref: userId });
    if (all) remembered.push({ platform, kind: 'all', ref: '' });
    if (remembered.length > 0) {
      await tx.insert(chatRemoved).values(remembered.map((r) => ({ ...r, removedAt: at })));
    }
    return { highlightHidden: hidden.length > 0, questionsRemoved };
  });
}

/**
 * True when a message must not come back. With `buffered` false nothing tells how old the message
 * is, so any removal of its writer, or a `/clear`, counts too.
 */
export async function wasRemoved(
  db: Database,
  line: { platform: string; messageId: string; userId: string },
  buffered: boolean,
): Promise<boolean> {
  const is = (kind: string, ref: string) =>
    and(eq(chatRemoved.kind, kind), eq(chatRemoved.ref, ref));
  const [row] = await db
    .select({ id: chatRemoved.id })
    .from(chatRemoved)
    .where(
      and(
        eq(chatRemoved.platform, line.platform),
        gte(chatRemoved.removedAt, new Date(Date.now() - REMOVED_KEEP_MS)),
        buffered
          ? is('message', line.messageId)
          : or(is('message', line.messageId), is('user', line.userId), is('all', '')),
      ),
    )
    .limit(1);
  return !!row;
}

/** Whether a chat event's message, its writer or the whole chat was removed after it was written. */
export async function removedSince(db: Database, event: StreamEvent, at: Date): Promise<boolean> {
  const is = (kind: string, ref: string) =>
    and(eq(chatRemoved.kind, kind), eq(chatRemoved.ref, ref));
  const [row] = await db
    .select({ id: chatRemoved.id })
    .from(chatRemoved)
    .where(
      and(
        eq(chatRemoved.platform, event.platform),
        gte(chatRemoved.removedAt, at),
        or(
          is('message', String(event.data.messageId ?? '')),
          is('user', event.source.userId),
          is('all', ''),
        ),
      ),
    )
    .limit(1);
  return !!row;
}

/** What piles up otherwise: finished questions, chat past its age and forgotten removals. */
export async function pruneChatFeatures(db: Database): Promise<void> {
  await db.delete(qnaQuestions).where(eq(qnaQuestions.status, 'done'));
  await db.delete(chatRecent).where(lt(chatRecent.createdAt, oldest()));
  await db
    .delete(chatRemoved)
    .where(lt(chatRemoved.removedAt, new Date(Date.now() - REMOVED_KEEP_MS)));
}

// --- The starter commands that belong to a feature ---

const COMMAND_STEPS = { highlight: 'highlight.show', ask: 'qna.ask', pixel: 'pixel.paint' };
export type FeatureCommand = keyof typeof COMMAND_STEPS;
export type FeatureCommandState = 'on' | 'off' | 'absent';

export const isFeatureCommand = (name: string): name is FeatureCommand =>
  Object.hasOwn(COMMAND_STEPS, name);

/** The seeded action: its name and its step, so an own command of that name is never touched. */
async function featureActions(db: Database, command: FeatureCommand) {
  return db
    .select({ id: actions.id, enabled: actions.enabled })
    .from(actions)
    .innerJoin(actionSteps, eq(actionSteps.actionId, actions.id))
    .where(
      and(
        sql`lower(${actions.name}) = ${`!${command}`}`,
        eq(actionSteps.stepType, COMMAND_STEPS[command]),
      ),
    );
}

export async function featureCommandStates(
  db: Database,
): Promise<Record<FeatureCommand, FeatureCommandState>> {
  const states = { highlight: 'absent', ask: 'absent', pixel: 'absent' } as Record<
    FeatureCommand,
    FeatureCommandState
  >;
  for (const command of Object.keys(COMMAND_STEPS) as FeatureCommand[]) {
    const [action] = await featureActions(db, command);
    if (action) states[command] = action.enabled ? 'on' : 'off';
  }
  return states;
}

export async function setFeatureCommand(
  db: Database,
  command: FeatureCommand,
  enabled: boolean,
): Promise<void> {
  const ids = (await featureActions(db, command)).map((a) => a.id);
  if (ids.length === 0) return;
  await db.update(actions).set({ enabled, updatedAt: new Date() }).where(inArray(actions.id, ids));
}

// --- Highlight ---

export async function getHighlight(db: Database): Promise<Highlight | null> {
  const [row] = await db.select().from(highlightState).where(eq(highlightState.id, 1));
  return row ? row : null;
}

export async function setHighlight(
  db: Database,
  line: ChatLine & { kind: 'message' | 'question'; questionId: number | null },
): Promise<Highlight> {
  const values = {
    kind: line.kind,
    platform: line.platform,
    messageId: line.messageId,
    userId: line.userId,
    displayName: line.displayName,
    content: line.content,
    questionId: line.questionId,
    shownAt: new Date(),
  };
  const [row] = await db
    .insert(highlightState)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: highlightState.id, set: values })
    .returning();
  return row;
}

export async function clearHighlight(db: Database): Promise<boolean> {
  const rows = await db.delete(highlightState).returning({ id: highlightState.id });
  return rows.length > 0;
}

// --- Q&A ---

export async function addQuestion(
  db: Database,
  line: ChatLine & { userLevel?: string },
): Promise<{ ok: true; position: number } | { ok: false; reason: 'full' | 'too-many' }> {
  const open = await db
    .select({ platform: qnaQuestions.platform, userId: qnaQuestions.userId })
    .from(qnaQuestions)
    .where(eq(qnaQuestions.status, 'queued'));
  if (open.length >= QUESTIONS_MAX) return { ok: false, reason: 'full' };
  const mine = open.filter((q) => q.platform === line.platform && q.userId === line.userId);
  if (mine.length >= QUESTIONS_PER_USER) return { ok: false, reason: 'too-many' };
  await db.insert(qnaQuestions).values({
    platform: line.platform,
    messageId: line.messageId,
    userId: line.userId,
    username: line.username,
    displayName: line.displayName,
    content: line.content,
    userLevel: line.userLevel,
  });
  return { ok: true, position: open.length + 1 };
}

/** The questions still to answer, oldest first, including the one on screen. */
export async function listQuestions(db: Database): Promise<Question[]> {
  return db
    .select()
    .from(qnaQuestions)
    .where(inArray(qnaQuestions.status, OPEN))
    .orderBy(asc(qnaQuestions.id));
}

/** Marks `id` as on screen; whatever was on screen before is done. Null when it is gone. */
export async function showQuestion(db: Database, id: number): Promise<Question | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(qnaQuestions)
      .set({ status: 'showing' })
      .where(and(eq(qnaQuestions.id, id), inArray(qnaQuestions.status, OPEN)))
      .returning();
    if (!row) return null;
    await tx
      .update(qnaQuestions)
      .set({ status: 'done' })
      .where(and(eq(qnaQuestions.status, 'showing'), sql`${qnaQuestions.id} <> ${id}`));
    return row;
  });
}

export async function getOpenQuestion(db: Database, id: number): Promise<Question | null> {
  const [row] = await db
    .select()
    .from(qnaQuestions)
    .where(and(eq(qnaQuestions.id, id), inArray(qnaQuestions.status, OPEN)));
  return row ? row : null;
}

export async function oldestWaitingQuestion(db: Database): Promise<number | null> {
  const [next] = await db
    .select({ id: qnaQuestions.id })
    .from(qnaQuestions)
    .where(eq(qnaQuestions.status, 'queued'))
    .orderBy(asc(qnaQuestions.id))
    .limit(1);
  return next?.id ?? null;
}

export async function finishShownQuestion(db: Database): Promise<void> {
  await db.update(qnaQuestions).set({ status: 'done' }).where(eq(qnaQuestions.status, 'showing'));
}

/** Automod refused it. The question on screen stays the one on screen. */
export async function blockQuestion(db: Database, id: number): Promise<void> {
  await db
    .update(qnaQuestions)
    .set({ status: 'blocked' })
    .where(and(eq(qnaQuestions.id, id), inArray(qnaQuestions.status, ['queued', 'blocked'])));
}

export async function removeQuestion(db: Database, id: number): Promise<boolean> {
  const rows = await db
    .delete(qnaQuestions)
    .where(eq(qnaQuestions.id, id))
    .returning({ id: qnaQuestions.id });
  return rows.length > 0;
}

export async function clearQuestions(db: Database): Promise<number> {
  const rows = await db.delete(qnaQuestions).returning({ status: qnaQuestions.status });
  return rows.filter((r) => OPEN.includes(r.status)).length;
}

// --- Pixel canvas ---

export async function paintPixel(
  db: Database,
  pixel: Pixel & { platform: string; userId: string },
): Promise<void> {
  await db
    .insert(pixelCanvas)
    .values(pixel)
    .onConflictDoUpdate({
      target: [pixelCanvas.x, pixelCanvas.y],
      set: {
        colour: pixel.colour,
        platform: pixel.platform,
        userId: pixel.userId,
        updatedAt: new Date(),
      },
    });
}

export async function listPixels(db: Database, size: CanvasSize): Promise<Pixel[]> {
  return db
    .select({ x: pixelCanvas.x, y: pixelCanvas.y, colour: pixelCanvas.colour })
    .from(pixelCanvas)
    .where(and(lt(pixelCanvas.x, size.width), lt(pixelCanvas.y, size.height)));
}

export async function clearPixels(db: Database): Promise<void> {
  await db.delete(pixelCanvas);
}

// --- Own badges ---

export async function listBadges(db: Database) {
  return db.select().from(chatBadges).orderBy(asc(chatBadges.id));
}

export async function createBadge(
  db: Database,
  badge: { name: string; symbol?: string; colour?: string; image?: string | null },
) {
  const [row] = await db.insert(chatBadges).values(badge).onConflictDoNothing().returning();
  return row ? row : null;
}

export async function deleteBadge(db: Database, id: number): Promise<boolean> {
  const rows = await db.delete(chatBadges).where(eq(chatBadges.id, id)).returning();
  return rows.length > 0;
}

export async function listGrants(db: Database) {
  return db.select().from(chatBadgeGrants).orderBy(asc(chatBadgeGrants.username));
}

async function badgeIdByName(db: Database, name: string): Promise<number | null> {
  const [row] = await db
    .select({ id: chatBadges.id })
    .from(chatBadges)
    .where(sql`lower(${chatBadges.name}) = ${name.toLowerCase()}`)
    .limit(1);
  return row?.id ?? null;
}

const login = (username: string) => username.replace(/^@/, '').toLowerCase();

/** False when there is no badge of that name. Granting twice is fine. */
export async function grantBadge(
  db: Database,
  badge: string,
  platform: string,
  username: string,
): Promise<boolean> {
  const badgeId = await badgeIdByName(db, badge);
  if (badgeId === null || !login(username)) return false;
  await db
    .insert(chatBadgeGrants)
    .values({ badgeId, platform, username: login(username) })
    .onConflictDoNothing();
  return true;
}

export async function revokeBadge(
  db: Database,
  badge: string,
  platform: string,
  username: string,
): Promise<boolean> {
  const badgeId = await badgeIdByName(db, badge);
  if (badgeId === null) return false;
  const rows = await db
    .delete(chatBadgeGrants)
    .where(
      and(
        eq(chatBadgeGrants.badgeId, badgeId),
        eq(chatBadgeGrants.platform, platform),
        eq(chatBadgeGrants.username, login(username)),
      ),
    )
    .returning();
  return rows.length > 0;
}
