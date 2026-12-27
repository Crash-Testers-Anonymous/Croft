/**
 * Handles OutboundCommands core dispatches with target='youtube'. This
 * service owns every direct YouTube API call, inbound and outbound — core
 * never talks to YouTube directly.
 */
import type { Database } from '@streamtool/db';
import { createLogger, formatDuration, type OutboundCommand } from '@streamtool/shared';
import type { BanManager } from './ban-manager.js';
import type { GoogleAccountAuth } from './google-auth.js';
import type { YoutubeChatPoller } from './poller.js';
import type { ChatSendLimiter } from './rate-limiter.js';
import { getDashboardSettingsRow } from './repo.js';
import {
  deleteLiveChatMessage,
  getChannelCreationDate,
  insertLiveChatBan,
  insertLiveChatMessage,
  updateStreamInfo,
} from './youtube-api.js';

const log = createLogger('youtube');

export interface CommandHandlerDeps {
  poller: YoutubeChatPoller;
  streamerAuth: GoogleAccountAuth;
  botAuth: GoogleAccountAuth | null;
  sendLimiter: ChatSendLimiter;
  banManager: BanManager;
  db?: Database;
}

export function createCommandHandler(
  deps: CommandHandlerDeps,
): (command: OutboundCommand) => Promise<void> {
  // Prefer the bot account for chat sends when one's configured, same as every other platform.
  const senderAuth = deps.botAuth ?? deps.streamerAuth;

  return async function handleCommand(command: OutboundCommand): Promise<void> {
    if (command.target !== 'youtube') return;

    switch (command.type) {
      case 'chat.send': {
        const payloadChatId = command.payload.liveChatId
          ? String(command.payload.liveChatId)
          : null;
        const activeIds = deps.poller.currentLiveChatIds;
        const targetChatIds =
          payloadChatId && activeIds.includes(payloadChatId)
            ? [payloadChatId]
            : activeIds.length > 0
              ? activeIds
              : [];
        const message = String(command.payload.message ?? '');
        if (targetChatIds.length === 0 || !message) {
          log.warn('chat.send dropped — no active live chat or empty message');
          return;
        }
        for (const chatId of targetChatIds) {
          deps.sendLimiter.enqueue(() =>
            insertLiveChatMessage(senderAuth.youtube, chatId, message),
          );
        }
        return;
      }

      case 'mod.ban': {
        const activeChatIds = deps.poller.currentLiveChatIds;
        const userId = String(command.payload.userId ?? '');
        if (activeChatIds.length === 0 || !userId) {
          log.warn('mod.ban dropped — missing active liveChatId or userId');
          return;
        }
        for (const chatId of activeChatIds) {
          await insertLiveChatBan(deps.streamerAuth.youtube, chatId, userId, {
            type: 'permanent',
          });
        }
        return;
      }

      case 'mod.unban': {
        const banId = String(command.payload.banId ?? '');
        const unbanUserId = String(command.payload.userId ?? '');
        if (!banId && unbanUserId) {
          await deps.banManager.liftForUser(deps.streamerAuth, unbanUserId);
          return;
        }
        if (!banId) {
          log.warn(
            'mod.unban requires payload.banId — YouTube has no lookup-ban-by-user endpoint, ' +
              'so unbanning permanent bans issued outside a mod.timeout is not currently supported.',
          );
          return;
        }
        await deps.banManager.liftEarly(deps.streamerAuth, banId);
        return;
      }

      case 'mod.timeout': {
        const activeChatIds = deps.poller.currentLiveChatIds;
        const userId = String(command.payload.userId ?? '');
        const username = String(command.payload.username ?? userId);
        const durationSec = Number(command.payload.durationSeconds ?? 300);
        if (activeChatIds.length === 0 || !userId) {
          log.warn('mod.timeout dropped — missing active liveChatId or userId');
          return;
        }
        for (const chatId of activeChatIds) {
          await deps.banManager.timeoutUser(
            deps.streamerAuth,
            chatId,
            userId,
            username,
            durationSec,
          );
        }
        return;
      }

      case 'mod.delete_message': {
        const messageId = String(command.payload.messageId ?? '');
        if (!messageId) {
          log.warn('mod.delete_message dropped — missing messageId');
          return;
        }
        await deleteLiveChatMessage(deps.streamerAuth.youtube, messageId);
        return;
      }

      case 'youtube.accountage': {
        const payloadChatId = command.payload.liveChatId
          ? String(command.payload.liveChatId)
          : null;
        const activeIds = deps.poller.currentLiveChatIds;
        const targetChatId =
          payloadChatId && activeIds.includes(payloadChatId)
            ? payloadChatId
            : deps.poller.currentLiveChatId;
        const userId = String(command.payload.userId ?? '');
        const username = String(command.payload.username ?? userId);
        if (!targetChatId || !userId) {
          log.warn('youtube.accountage dropped — no active live chat or missing userId');
          return;
        }
        let created: Date | null;
        try {
          created = await getChannelCreationDate(deps.streamerAuth.youtube, userId);
        } catch (err) {
          log.error('youtube.accountage: getChannelCreationDate failed', { error: err });
          deps.sendLimiter.enqueue(() =>
            insertLiveChatMessage(
              senderAuth.youtube,
              targetChatId,
              "Couldn't check account age right now — try again in a bit.",
            ),
          );
          return;
        }
        const message = created
          ? `${username}'s account is ${formatDuration(Date.now() - created.getTime())} old.`
          : `Could not look up ${username}'s account.`;
        deps.sendLimiter.enqueue(() =>
          insertLiveChatMessage(senderAuth.youtube, targetChatId, message),
        );
        return;
      }

      case 'stream.update_info': {
        const broadcastIds = deps.poller.currentBroadcastIds;
        if (broadcastIds.length === 0) {
          log.warn('stream.update_info dropped — no active broadcast detected');
          return;
        }

        let shortsBroadcastId: string | null = null;
        if (deps.db) {
          try {
            const settings = await getDashboardSettingsRow(deps.db);
            if (typeof settings.youtubeShortsBroadcastId === 'string') {
              shortsBroadcastId = settings.youtubeShortsBroadcastId;
            }
          } catch (err) {
            log.error('stream.update_info: failed to fetch dashboard settings', { error: err });
          }
        }

        const baseTitle = command.payload.title as string | undefined;
        const description = command.payload.description as string | undefined;
        const categoryId = command.payload.categoryId as string | undefined;

        for (const bId of broadcastIds) {
          let title = baseTitle;
          if (title !== undefined && shortsBroadcastId && bId === shortsBroadcastId) {
            if (!title.endsWith(' [Shorts]')) {
              title = `${title} [Shorts]`;
            }
          }
          await updateStreamInfo(deps.streamerAuth.youtube, bId, {
            title,
            description,
            categoryId,
          });
        }
        return;
      }

      default:
        log.warn(`unhandled command type "${command.type}"`, { commandType: command.type });
    }
  };
}
