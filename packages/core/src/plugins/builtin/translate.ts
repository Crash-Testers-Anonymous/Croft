/**
 * Chat translation, core's half: decide what may be translated (settings, automod, rate limit) and
 * hand it to the ai service, which owns the model.
 *
 *   translate.command  backs `!translate [to:xx] [text]`; with no text it takes the last message.
 *   translate.auto     runs on every chat.message and does nothing until switched on.
 */
import { chatMessages, speechConfig } from '@streamtool/db';
import {
  type ActionStepContext,
  hasLink,
  normaliseSpeechSettings,
  parseTranslateArgs,
  type SpeechSettings,
  TRANSLATE_TEXT_MAX,
  type UserLevel,
  worthTranslating,
} from '@streamtool/shared';
import { and, desc, eq, gt, ne, notLike } from 'drizzle-orm';
import { Cached } from '../../cached.js';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { findTrippedRule } from './automod.js';
import { canSendChat, chatContext, reply } from './reply.js';
import { type BuiltinStepDeps, chatMessageText, commandArgs, manifest } from './shared.js';

/** "The last message" means one said recently, not yesterday's. */
const LAST_MESSAGE_WINDOW_MS = 10 * 60_000;

export function registerTranslateSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  const cachedSettings = new Cached<SpeechSettings>();
  const settings = () =>
    cachedSettings.get(async () => {
      const [row] = await db.select().from(speechConfig).where(eq(speechConfig.id, 1));
      return normaliseSpeechSettings(row?.settings);
    });

  /** Link guard and automod on what was said; the ai service checks the translation again. */
  async function passesAutomod(text: string, userLevel: UserLevel): Promise<boolean> {
    if (hasLink(text)) return false;
    if (userLevel === 'broadcaster') return true;
    return findTrippedRule(text, await repo.getEnabledAutomodRules(db), userLevel) === null;
  }

  async function send(
    context: ActionStepContext,
    job: {
      text: string;
      to: string;
      name: string;
      userId: string;
      userLevel: UserLevel;
      chat: boolean;
      overlay: boolean;
    },
  ): Promise<void> {
    const { event } = context;
    await publishCommand(publisher, {
      target: 'ai',
      type: 'translate.chat',
      payload: {
        ...job,
        text: job.text.slice(0, TRANSLATE_TEXT_MAX),
        platform: event.platform,
        messageId: (event.data as { messageId?: unknown }).messageId,
        chatContext: chatContext(event),
        // A platform that cannot be replied to still gets it on screen.
        chat: job.chat && canSendChat(event.platform),
        overlay: job.overlay || !canSendChat(event.platform),
      },
    });
  }

  const level = (data: unknown) =>
    (data as { userLevel?: UserLevel } | undefined)?.userLevel ?? 'everyone';

  registerActionStep(manifest('translate.command'), {
    type: 'translate.command',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const { event } = context;
      const { to, text: typed } = parseTranslateArgs(commandArgs(event));
      let text = typed;
      let name = event.source.displayName;
      let userId = event.source.userId;
      let userLevel = level(event.data);

      if (!text) {
        const [last] = await db
          .select()
          .from(chatMessages)
          .where(
            and(
              eq(chatMessages.platform, event.platform),
              ne(chatMessages.userId, event.source.userId),
              notLike(chatMessages.content, '!%'),
              gt(chatMessages.timestamp, new Date(Date.now() - LAST_MESSAGE_WINDOW_MS)),
            ),
          )
          .orderBy(desc(chatMessages.id))
          .limit(1);
        if (!last) {
          await reply(publisher, event, 'Usage: !translate [to:es] <text>');
          return { ok: true };
        }
        text = last.content;
        name = last.displayName ?? last.username;
        userId = last.userId;
        userLevel = 'everyone'; // the author's level is not stored: apply every rule
      }

      if (!(await passesAutomod(text, userLevel))) return { ok: true };
      const config = await settings();
      await send(context, {
        text,
        to: to ?? config.chatTranslateTo,
        name,
        userId,
        userLevel,
        chat: true,
        overlay: false,
      });
      return { ok: true };
    },
  });

  registerActionStep(manifest('translate.auto'), {
    type: 'translate.auto',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const { event } = context;
      const text = chatMessageText(event);
      if (!worthTranslating(text)) return { ok: true };
      const config = await settings();
      if (!config.autoTranslate) return { ok: true };
      const userLevel = level(event.data);
      if (userLevel === 'broadcaster' || !(await passesAutomod(text, userLevel))) {
        return { ok: true };
      }

      const key = `streamtool:translate:auto:${Math.floor(Date.now() / 60_000)}`;
      const used = await publisher.incr(key);
      if (used === 1) await publisher.expire(key, 120);
      if (used > config.autoPerMinute) return { ok: true };

      await send(context, {
        text,
        to: config.chatTranslateTo,
        name: event.source.displayName,
        userId: event.source.userId,
        userLevel,
        chat: config.autoOutput !== 'overlay',
        overlay: config.autoOutput !== 'chat',
      });
      return { ok: true };
    },
  });
}
