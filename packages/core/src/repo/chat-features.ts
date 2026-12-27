/**
 * Storage for the highlight overlay, the Q&A list, own chat badges and the pixel canvas. See
 * ../chat-features.ts for the rules on top.
 */
import {
  chatBadgeGrants,
  chatBadges,
  chatRecent,
  type Database,
  highlightState,
  overlaySettings,
  pixelCanvas,
  qnaQuestions,
} from '@streamtool/db';
import type { CanvasSize, ChatRemoval, Pixel } from '@streamtool/shared';
import { and, asc, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';

export const RECENT_MAX = 200;
export const RECENT_MAX_AGE_MS = 2 * 60 * 60_000;
export const QUESTIONS_MAX = 100;
export const QUESTIONS_PER_USER = 3;
const OPEN = ['queued', 'showing'];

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

export async function recordChatMessage(
  db: Database,
  line: ChatLine & { userLevel: string },
): Promise<void> {
  const [row] = await db.insert(chatRecent).values(line).returning({ id: chatRecent.id });
  await db
    .delete(chatRecent)
    .where(or(lt(chatRecent.id, row.id - RECENT_MAX + 1), lt(chatRecent.createdAt, oldest())));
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
          sql`lower(${chatRecent.displayName}) = ${wanted}`,
        ),
      ),
    )
    .orderBy(desc(chatRecent.id))
    .limit(1);
  return row ? row : null;
}

// --- Moderation ---

/** Removes what a moderator removed from chat, everywhere it could be shown again. */
export async function applyRemoval(
  db: Database,
  removal: ChatRemoval,
): Promise<{ highlightHidden: boolean; questionsRemoved: number }> {
  // Every ChatRemoval names a message, a viewer or "all"; anything else matches nothing.
  const match = (table: typeof chatRecent | typeof qnaQuestions | typeof highlightState) => {
    const onPlatform = eq(table.platform, removal.platform);
    if (removal.messageId) return and(onPlatform, eq(table.messageId, removal.messageId));
    if (removal.userId) return and(onPlatform, eq(table.userId, removal.userId));
    return removal.all ? onPlatform : sql`false`;
  };
  return db.transaction(async (tx) => {
    await tx.delete(chatRecent).where(match(chatRecent));
    const hidden = await tx
      .delete(highlightState)
      .where(match(highlightState))
      .returning({ id: highlightState.id });
    const questions = await tx
      .delete(qnaQuestions)
      .where(match(qnaQuestions))
      .returning({ id: qnaQuestions.id });
    return { highlightHidden: hidden.length > 0, questionsRemoved: questions.length };
  });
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
  line: ChatLine,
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

/** Finishes the question on screen and shows the oldest waiting one, if any. */
export async function nextQuestion(db: Database): Promise<Question | null> {
  await db.update(qnaQuestions).set({ status: 'done' }).where(eq(qnaQuestions.status, 'showing'));
  const [next] = await db
    .select({ id: qnaQuestions.id })
    .from(qnaQuestions)
    .where(eq(qnaQuestions.status, 'queued'))
    .orderBy(asc(qnaQuestions.id))
    .limit(1);
  return next ? showQuestion(db, next.id) : null;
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
