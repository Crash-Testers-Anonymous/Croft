/**
 * Action steps for the highlight overlay, Q&A, screen toys, the pixel canvas and own badges.
 *
 * `highlight.show` backs `!highlight` (mod-only trigger), `qna.ask` backs `!ask`, `pixel.paint`
 * backs `!pixel` and also works from a channel point redemption's text input.
 */
import { randomUUID } from 'node:crypto';
import {
  cleanChatText,
  HIGHLIGHT_TEXT_MAX,
  parsePixelArgs,
  parseToyParams,
  QUESTION_TEXT_MAX,
  type StreamEvent,
  TOY_OBS_TTL_SECONDS,
  toyObsKey,
} from '@streamtool/shared';
import {
  blockedByAutomod,
  CHAT_OVERLAYS,
  canvasSettings,
  hideHighlight,
  inChatOrder,
  pushOverlay,
  showNextQuestion,
  showOnScreen,
} from '../../chat-features.js';
import * as repo from '../../repo/chat-features.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

const words = (event: StreamEvent) => commandArgs(event).filter(Boolean);

/** The message a `!highlight` points at: the replied-to one, else a named viewer's last one. */
async function wantedMessage(deps: BuiltinStepDeps, event: StreamEvent) {
  const data = event.data as Record<string, unknown>;
  const parentId = data.parentMessageId;
  if (typeof parentId === 'string') {
    const userId = String(data.parentUserId ?? '');
    const parent = { platform: event.platform, messageId: parentId, userId };
    const stored = await repo.findRecentByMessageId(deps.db, event.platform, parentId);
    if (await repo.wasRemoved(deps.db, parent, !!stored)) return null;
    if (stored) return stored;
    // Older than the buffer: the reply itself carries the message.
    const content = cleanChatText(data.parentMessageText, HIGHLIGHT_TEXT_MAX);
    if (!content || !userId) return null;
    const username = String(data.parentUserName ?? '');
    return {
      platform: event.platform,
      messageId: parentId,
      userId,
      username,
      displayName: String(data.parentDisplayName ?? username),
      content,
      userLevel: 'everyone',
    };
  }
  const name = words(event).join(' ');
  return name ? repo.latestByUser(deps.db, event.platform, name) : null;
}

export function registerChatFeatureSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;
  const reply = (event: StreamEvent, message: string) =>
    sendChatMessage(publisher, undefined, event, message);

  registerActionStep(manifest('highlight.show'), {
    type: 'highlight.show',
    schema: { type: 'object', properties: {} },
    async execute({ event, log }) {
      if (['off', 'hide', 'clear'].includes(words(event)[0]?.toLowerCase() ?? '')) {
        await hideHighlight(db, publisher);
        return { ok: true };
      }
      // In order with moderation, so a deletion cannot slip between looking and showing.
      const result = await inChatOrder(async () => {
        const message = await wantedMessage(deps, event);
        return message ? showOnScreen(db, publisher, message) : null;
      });
      if (!result) {
        await reply(
          event,
          'Reply to a message with !highlight (Twitch), or use !highlight <viewer> / !highlight off.',
        );
        return { ok: true };
      }
      if (!result.ok) log(`highlight.show: ${result.error}`);
      return { ok: true };
    },
  });

  registerActionStep(manifest('highlight.hide'), {
    type: 'highlight.hide',
    schema: { type: 'object', properties: {} },
    async execute() {
      await hideHighlight(db, publisher);
      return { ok: true };
    },
  });

  registerActionStep(manifest('qna.ask'), {
    type: 'qna.ask',
    schema: { type: 'object', properties: {} },
    async execute({ event, log }) {
      const settings = await repo.storedOverlaySettings(db, 'highlight');
      if (settings.questionsOpen !== true) return { ok: true };
      const data = event.data as { userInput?: unknown; messageId?: unknown; userLevel?: unknown };
      const content = cleanChatText(data.userInput ?? words(event).join(' '), QUESTION_TEXT_MAX);
      const name = event.source.displayName || event.source.username;
      if (!content) {
        await reply(event, `${name}, type your question after !ask.`);
        return { ok: true };
      }
      const rule = await blockedByAutomod(db, content, String(data.userLevel ?? 'everyone'));
      if (rule) {
        log(`qna.ask: question blocked by automod rule "${rule}"`);
        return { ok: true };
      }
      const result = await repo.addQuestion(db, {
        userLevel: String(data.userLevel ?? 'everyone'),
        platform: event.platform,
        messageId: typeof data.messageId === 'string' ? data.messageId : null,
        userId: event.source.userId,
        username: event.source.username,
        displayName: name,
        content,
      });
      await reply(
        event,
        result.ok
          ? `${name}, your question is number ${result.position} in the list.`
          : result.reason === 'full'
            ? `${name}, the question list is full.`
            : `${name}, you already have ${repo.QUESTIONS_PER_USER} questions waiting.`,
      );
      return { ok: true };
    },
  });

  registerActionStep(manifest('qna.next'), {
    type: 'qna.next',
    schema: { type: 'object', properties: {} },
    async execute() {
      await showNextQuestion(db, publisher);
      return { ok: true };
    },
  });

  registerActionStep(manifest('pixel.paint'), {
    type: 'pixel.paint',
    schema: { type: 'object', properties: {} },
    async execute({ event }) {
      const data = event.data as { userInput?: unknown; userLevel?: unknown };
      const args =
        typeof data.userInput === 'string' ? data.userInput.trim().split(/\s+/) : words(event);
      // A redemption's text is viewer input, so it can never clear.
      if (event.type === 'chat.command' && args[0]?.toLowerCase() === 'clear') {
        if (data.userLevel !== 'moderator' && data.userLevel !== 'broadcaster') {
          return { ok: true };
        }
        await repo.clearPixels(db);
        await pushOverlay(publisher, 'pixel-canvas', 'pixel.clear');
        return { ok: true };
      }
      const canvas = await canvasSettings(db);
      if (!canvas.open) return { ok: true };
      const pixel = parsePixelArgs(args, canvas);
      if (!pixel) return { ok: true };
      await repo.paintPixel(db, {
        ...pixel,
        platform: event.platform,
        userId: event.source.userId,
      });
      await pushOverlay(publisher, 'pixel-canvas', 'pixel.set', { ...pixel });
      return { ok: true };
    },
  });

  registerActionStep(manifest('toy.play'), {
    type: 'toy.play',
    schema: {
      type: 'object',
      properties: {
        toy: { type: 'string' },
        count: { type: 'number' },
        seconds: { type: 'number' },
        title: { type: 'string' },
        sceneName: { type: 'string' },
        sourceName: { type: 'string' },
      },
    },
    async execute({ event }, params) {
      const toy = parseToyParams(params);
      if (!toy) return { ok: false, error: `unknown toy "${String(params.toy)}"` };
      // An overlay cannot touch OBS sources; these two ask the OBS integration to.
      const obs =
        toy.toy === 'barrel-roll' && toy.sceneName && toy.sourceName
          ? { action: 'ToyBarrelRoll', sceneName: toy.sceneName, sourceName: toy.sourceName }
          : toy.toy === 'game-boy' && toy.sourceName
            ? { action: 'ToyCamera', sourceName: toy.sourceName }
            : null;
      // Toys wait their turn on screen, so the OBS part is kept until the overlay starts this one.
      const id = obs ? randomUUID() : null;
      if (id) {
        const payload = JSON.stringify({ ...obs, seconds: toy.seconds });
        await publisher.set(toyObsKey(id), payload, 'EX', TOY_OBS_TTL_SECONDS);
      }
      await pushOverlay(publisher, 'screen-toys', 'toy.play', {
        toy: toy.toy,
        count: toy.count,
        seconds: toy.seconds,
        title: toy.title,
        name: event.source.displayName || event.source.username,
        ...(id ? { id } : {}),
      });
      return { ok: true };
    },
  });

  for (const type of ['badge.grant', 'badge.revoke'] as const) {
    registerActionStep(manifest(type), {
      type,
      schema: {
        type: 'object',
        properties: { badge: { type: 'string' }, from: { enum: ['sender', 'argument'] } },
      },
      async execute({ event }, params) {
        const username = params.from === 'argument' ? words(event)[0] : event.source.username;
        if (!username) return { ok: true };
        const change = type === 'badge.grant' ? repo.grantBadge : repo.revokeBadge;
        const done = await change(db, String(params.badge ?? ''), event.platform, username);
        if (!done) return { ok: false, error: `no badge "${String(params.badge)}" to change` };
        for (const overlay of CHAT_OVERLAYS) await pushOverlay(publisher, overlay, 'badges.update');
        return { ok: true };
      },
    });
  }
}
