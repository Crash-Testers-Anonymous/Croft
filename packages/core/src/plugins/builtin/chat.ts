/**
 * Chat-facing builtin action steps: sending/help/link moderation. Split out of what used to be
 * one 1,200+-line builtin.ts — see this directory's own index.ts for the split rationale.
 */
import type { ActionStepContext, Platform } from '@streamtool/shared';
import { type CommandInfo, listCommands } from '../../commands.js';
import { actionsOfGamesThatAreOff } from '../../games/screen.js';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { CONNECTOR_BY_PLATFORM } from '../platform-targets.js';
import { registerActionStep } from '../registry.js';
import {
  type BuiltinStepDeps,
  CHAT_LINK_PATTERN,
  CHAT_MESSAGE_MAX_LEN,
  chatMessageText,
  commandArgs,
  manifest,
  sendChatMessage,
} from './shared.js';

/**
 * Renders the derived command list into one chat-appropriate message. Only commands with a
 * clean literal name are listed by name — a chatter can't type a regex pattern, and a
 * "complex"/ambiguous action has no single name to show — so those are silently omitted from
 * the rendered list rather than shown as a broken-looking entry (they're still visible on the
 * Dashboard's Commands page, which shows the raw pattern). Disabled commands are also omitted:
 * this is what fires in chat right now, not a full inventory.
 *
 * Truncates rather than silently overflowing the platform's message-length limit: once adding
 * the next command (plus room for a trailing "+N more") would cross CHAT_MESSAGE_MAX_LEN, it
 * stops and appends how many were left out, so the streamer sees the list was cut instead of the
 * platform (or connector) doing something unexpected with an oversized message.
 */
export function formatCommandsMessage(commands: CommandInfo[]): string {
  const names = commands
    .filter((c) => c.enabled && c.command)
    .map((c) => `!${c.command}`)
    .sort((a, b) => a.localeCompare(b));

  if (names.length === 0) return 'No commands are configured yet.';

  const prefix = 'Commands: ';
  const shown: string[] = [];
  let len = prefix.length;
  for (let i = 0; i < names.length; i++) {
    const sep = shown.length > 0 ? ', ' : '';
    const remainingAfterThis = names.length - i - 1;
    const reserve = remainingAfterThis > 0 ? ` +${remainingAfterThis} more`.length : 0;
    if (len + sep.length + names[i].length + reserve > CHAT_MESSAGE_MAX_LEN) break;
    shown.push(names[i]);
    len += sep.length + names[i].length;
  }

  const omitted = names.length - shown.length;
  return prefix + shown.join(', ') + (omitted > 0 ? ` +${omitted} more` : '');
}

export function registerChatSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('chat.send'), {
    type: 'chat.send',
    schema: {
      type: 'object',
      properties: { message: { type: 'string' }, platform: { type: 'string' } },
    },
    async execute(context: ActionStepContext, params) {
      const message = String(params.message ?? '');
      const targetPlatform = params.platform as Platform | 'all' | undefined;
      await sendChatMessage(publisher, targetPlatform, context.event, message);
      return { ok: true };
    },
  });

  // Bot-authenticated reply to whichever Discord channel triggered this action — distinct from
  // discord.send (which needs an explicit channelId/purpose/webhook param) because the whole
  // point here is "reply where the command came from" with zero params to fill in. Only makes
  // sense on an event that actually came from Discord's bot connection, since channelId is
  // captured there (see discord.ts's message-to-StreamEvent mapping) and nowhere else. No-ops
  // (rather than erroring) on a non-Discord trigger so this can sit in a shared action alongside
  // chat.send without an extra conditionTree branch per platform.
  registerActionStep(manifest('discord.reply'), {
    type: 'discord.reply',
    schema: { type: 'object', properties: { message: { type: 'string' } } },
    async execute(context: ActionStepContext, params) {
      if (context.event.platform !== 'discord') return { ok: true };
      const channelId = (context.event.data as { channelId?: unknown } | undefined)?.channelId;
      if (!channelId) return { ok: false, error: 'triggering Discord event has no channelId' };
      await publishCommand(publisher, {
        target: 'integrations',
        type: 'discord.send',
        payload: { message: String(params.message ?? ''), channelId: String(channelId) },
      });
      return { ok: true };
    },
  });

  // Built-in listing companion to chat.send: a streamer wires this up themselves (trigger =
  // chat.command "help" or similar, step = chat.help) the same way as any other action — this
  // just registers the step type, it doesn't create the action for them. Reuses the same
  // command-derivation function (commands.ts) the Dashboard's /commands page and public-api's
  // public endpoint consume, in-process rather than round-tripping through core's own HTTP API.
  registerActionStep(manifest('chat.help'), {
    type: 'chat.help',
    schema: {
      type: 'object',
      properties: { platform: { type: 'string' } },
    },
    async execute(context: ActionStepContext, params) {
      const hidden = await actionsOfGamesThatAreOff(db);
      const commands = (await listCommands(db)).filter((c) => !hidden.has(c.actionId));
      const message = formatCommandsMessage(commands);
      const targetPlatform = params.platform as Platform | 'all' | undefined;
      await sendChatMessage(publisher, targetPlatform, context.event, message);
      return { ok: true, output: { message } };
    },
  });

  // Mod-only. Grants the mentioned viewer a one-time exemption from chat.link_guard below —
  // resolved via the same loyalty-account username lookup !give uses (a local cache of who's
  // chatted, not a platform API call), since there's no cross-platform username→id lookup
  // otherwise. Consumed the moment chat.link_guard sees them post a link, not time-boxed.
  registerActionStep(manifest('permit.grant'), {
    type: 'permit.grant',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const reply = (message: string) =>
        sendChatMessage(publisher, undefined, context.event, message);
      const targetUsername = (commandArgs(context.event)[0] ?? '').replace(/^@/, '');
      if (!targetUsername) {
        await reply('Usage: !permit <user>');
        return { ok: true };
      }
      const account = await repo.findLoyaltyAccountByUsername(
        db,
        context.event.platform,
        targetUsername,
      );
      if (!account) {
        await reply(`${targetUsername} hasn't chatted yet — can't permit them.`);
        return { ok: true };
      }
      await repo.setVariable(db, 'user', 'link_permit', true, account.userId);
      await reply(`${account.username} may post one link.`);
      return { ok: true, output: { userId: account.userId } };
    },
  });

  // The enforcement half of permit.grant above — wired up (via migration, not a starter command)
  // to fire on every chat.message, not a !command. A minimal, deliberately narrow slice of the
  // full automod rule engine planned for Tier 3 (colors/symbols/words/AI evasion detection):
  // this only ever looks at bare URLs. Silently no-ops on a platform with no messageId to delete
  // (TikTok) rather than erroring — the chat warning below still gets sent either way.
  registerActionStep(manifest('chat.link_guard'), {
    type: 'chat.link_guard',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      if (!CHAT_LINK_PATTERN.test(chatMessageText(event))) return { ok: true };
      const level = (event.data as { userLevel?: string } | undefined)?.userLevel ?? 'everyone';
      if (level === 'moderator' || level === 'broadcaster') return { ok: true };

      const permitted = await repo.getVariable(db, 'user', 'link_permit', event.source.userId);
      if (permitted === true) {
        await repo.setVariable(db, 'user', 'link_permit', false, event.source.userId); // one-time — consume it
        return { ok: true, output: { permitted: true } };
      }

      const messageId = (event.data as { messageId?: unknown } | undefined)?.messageId;
      const target = CONNECTOR_BY_PLATFORM[event.platform];
      if (target && messageId) {
        await publishCommand(publisher, {
          target,
          type: 'mod.delete_message',
          payload: { messageId: String(messageId) },
        });
      }
      await sendChatMessage(
        publisher,
        undefined,
        event,
        `${event.source.username}, links aren't allowed. A mod can !permit you to post one.`,
      );
      return { ok: true, output: { blocked: true } };
    },
  });
}
