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
  HIGHLIGHT_TEXT_MAX,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { findTrippedRule } from './plugins/builtin/automod.js';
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

/** Puts a question on screen; null (none left) clears the screen. */
export async function showQuestion(
  db: Database,
  publisher: Redis,
  question: repo.Question | null,
): Promise<ShowResult> {
  if (!question) {
    await hideHighlight(db, publisher);
    return { ok: false, error: 'No question to show.' };
  }
  return showOnScreen(db, publisher, question, question.id);
}

export async function canvasSettings(db: Database): Promise<CanvasSize & { open: boolean }> {
  const stored = await repo.storedOverlaySettings(db, 'pixel-canvas');
  return {
    open: stored.open === true,
    width: Number(stored.width) || 32,
    height: Number(stored.height) || 18,
  };
}

async function onEvent(db: Database, publisher: Redis, event: StreamEvent): Promise<void> {
  const removal = chatRemoval(event);
  if (removal) {
    const { highlightHidden } = await repo.applyRemoval(db, removal);
    if (highlightHidden) await pushOverlay(publisher, 'highlight', 'highlight.hide');
    return;
  }
  if (event.type !== 'chat.message' || !event.source.userId) return;
  const data = event.data as {
    text?: unknown;
    message?: unknown;
    messageId?: unknown;
    userLevel?: unknown;
  };
  const content = cleanChatText(data.text ?? data.message, HIGHLIGHT_TEXT_MAX);
  if (!content) return;
  await repo.recordChatMessage(db, {
    platform: event.platform,
    messageId: typeof data.messageId === 'string' ? data.messageId : null,
    userId: event.source.userId,
    username: event.source.username,
    displayName: event.source.displayName || event.source.username,
    content,
    userLevel: typeof data.userLevel === 'string' ? data.userLevel : 'everyone',
  });
}

// One at a time and in arrival order, so a deletion can never overtake the message it deletes.
let queue: Promise<void> = Promise.resolve();

export function handleChatFeatureEvent(
  db: Database,
  publisher: Redis,
  event: StreamEvent,
): Promise<void> {
  queue = queue
    .then(() => onEvent(db, publisher, event))
    .catch((error) => log.error('chat feature event failed', { eventId: event.id, error }));
  return queue;
}
