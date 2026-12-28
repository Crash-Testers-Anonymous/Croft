/**
 * Highlight, Q&A, pixel canvas and badge rules: what reaches the screen and what a moderator's
 * action takes off it again. Storage is repo/chat-features.ts; the overlays get `overlay.trigger`
 * pushes and read the same tables when they (re)connect.
 */
import type { Database } from '@streamtool/db';
import {
  type CanvasSize,
  chatRemoval,
  cleanChatText,
  createLogger,
  findTrippedRule,
  HIGHLIGHT_TEXT_MAX,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { eventTime } from './event-order.js';
import { publishCommand } from './redis.js';
import { getEnabledAutomodRules } from './repo/automod.js';
import * as repo from './repo/chat-features.js';

const log = createLogger('core').child({ module: 'chat-features' });
export const CHAT_OVERLAYS = ['chat-box', 'chat-box-horizontal'];

export async function pushOverlay(
  publisher: Redis,
  overlay: string,
  type: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: { overlay, type, data },
  });
}

/** The name of the automod rule a text trips, or null. */
export async function blockedByAutomod(
  db: Database,
  text: string,
  userLevel: string,
): Promise<string | null> {
  if (userLevel === 'broadcaster') return null;
  const rules = await getEnabledAutomodRules(db);
  return findTrippedRule(text, rules, userLevel as UserLevel)?.name ?? null;
}

export function highlightData(h: repo.Highlight): Record<string, unknown> {
  return {
    kind: h.kind,
    platform: h.platform,
    messageId: h.messageId,
    userId: h.userId,
    name: h.displayName,
    text: h.content,
  };
}

export type ShowResult = { ok: true } | { ok: false; error: string };

export async function showOnScreen(
  db: Database,
  publisher: Redis,
  line: repo.ChatLine & { userLevel?: string },
  questionId: number | null = null,
): Promise<ShowResult> {
  const content = cleanChatText(line.content, HIGHLIGHT_TEXT_MAX);
  if (!content) return { ok: false, error: 'There is nothing to show.' };
  const rule = await blockedByAutomod(db, content, line.userLevel ?? 'everyone');
  if (rule) return { ok: false, error: `Blocked by the automod rule "${rule}".` };
  const shown = await repo.setHighlight(db, {
    ...line,
    content,
    kind: questionId === null ? 'message' : 'question',
    questionId,
  });
  await pushOverlay(publisher, 'highlight', 'highlight.show', highlightData(shown));
  return { ok: true };
}

export async function hideHighlight(db: Database, publisher: Redis): Promise<void> {
  await repo.clearHighlight(db);
  await pushOverlay(publisher, 'highlight', 'highlight.hide');
}

/**
 * Puts a question on screen; null when it is gone. A refused one is marked so, and whatever was
 * on screen stays there.
 */
export async function putQuestionOnScreen(
  db: Database,
  publisher: Redis,
  id: number,
): Promise<ShowResult | null> {
  const question = await repo.getOpenQuestion(db, id);
  if (!question) return null;
  const rule = await blockedByAutomod(db, question.content, question.userLevel);
  if (rule) {
    await repo.blockQuestion(db, id);
    return { ok: false, error: `Blocked by the automod rule "${rule}".` };
  }
  if (!(await repo.showQuestion(db, id))) return null;
  return showOnScreen(db, publisher, question, id);
}

/** The oldest waiting question; with none left the screen is cleared and null returned. */
export async function showNextQuestion(db: Database, publisher: Redis): Promise<ShowResult | null> {
  const id = await repo.oldestWaitingQuestion(db);
  if (id !== null) return putQuestionOnScreen(db, publisher, id);
  await repo.finishShownQuestion(db);
  await hideHighlight(db, publisher);
  return null;
}

export async function canvasSettings(db: Database): Promise<CanvasSize & { open: boolean }> {
  const stored = await repo.storedOverlaySettings(db, 'pixel-canvas');
  return {
    open: stored.open === true,
    width: Number(stored.width) || 32,
    height: Number(stored.height) || 18,
  };
}

function chatLine(event: StreamEvent): repo.NewChatLine | null {
  if (event.type !== 'chat.message' || !event.source.userId) return null;
  const data = event.data as {
    text?: unknown;
    message?: unknown;
    messageId?: unknown;
    userLevel?: unknown;
  };
  const content = cleanChatText(data.text ?? data.message, HIGHLIGHT_TEXT_MAX);
  if (!content) return null;
  return {
    platform: event.platform,
    messageId: typeof data.messageId === 'string' ? data.messageId : null,
    userId: event.source.userId,
    username: event.source.username,
    displayName: event.source.displayName || event.source.username,
    content,
    userLevel: typeof data.userLevel === 'string' ? data.userLevel : 'everyone',
    createdAt: eventTime(event),
  };
}

export function startChatFeatureCleanup(db: Database, everyMs = 5 * 60_000): NodeJS.Timeout {
  return setInterval(() => {
    repo
      .pruneChatFeatures(db)
      .catch((error) => log.error('chat feature clean-up failed', { error }));
  }, everyMs);
}

// One at a time and in arrival order, so a deletion can never overtake the message it deletes.
let queue: Promise<unknown> = Promise.resolve();

/** Runs `work` after every event already handed in, and before any later one. */
export function inChatOrder<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

/** Resolves when every line and removal handed in so far is stored. */
export const chatStored = (): Promise<unknown> => queue;

let lines: repo.NewChatLine[] = [];
let storing: Promise<void> | null = null;

/** Lines that come in while the database is busy go in together. The list never keeps more than
 * RECENT_MAX, so neither does this. */
function storeLine(db: Database, line: repo.NewChatLine): Promise<void> {
  lines.push(line);
  if (lines.length > repo.RECENT_MAX) lines.shift();
  storing ??= inChatOrder(async () => {
    const batch = lines;
    lines = [];
    storing = null;
    await repo.recordChatMessage(db, ...batch);
  }).catch((error) => log.error('chat lines not stored', { error }));
  return storing;
}

/** Stores a chat line, or takes a removal off the screen. Only the second can fail. */
export async function handleChatFeatureEvent(
  db: Database,
  publisher: Redis,
  event: StreamEvent,
  late = false,
): Promise<void> {
  const removal = chatRemoval(event);
  if (removal) {
    await inChatOrder(async () => {
      const { highlightHidden } = await repo.applyRemoval(db, removal, eventTime(event), late);
      if (highlightHidden) await pushOverlay(publisher, 'highlight', 'highlight.hide');
    });
    return;
  }
  const line = chatLine(event);
  if (line) await storeLine(db, line);
}
