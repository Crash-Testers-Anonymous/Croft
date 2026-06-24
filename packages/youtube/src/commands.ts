/**
 * Handles OutboundCommands core dispatches with target='youtube'. This
 * service owns every direct YouTube API call, inbound and outbound — core
 * never talks to YouTube directly.
 */
import { createLogger, formatDuration, type OutboundCommand } from '@streamtool/shared';
import type { BanManager } from './ban-manager.js';
import type { GoogleAccountAuth } from './google-auth.js';
import type { YoutubeChatPoller } from './poller.js';
import type { ChatSendLimiter } from './rate-limiter.js';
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
        const liveChatId = deps.poller.currentLiveChatId;
        const message = String(command.payload.message ?? '');
        if (!liveChatId || !message) {
          log.warn('chat.send dropped — no active live chat or empty message');
          return;
        }
        deps.sendLimiter.enqueue(() =>
          insertLiveChatMessage(senderAuth.youtube, liveChatId, message),
        );
        return;
      }

      case 'mod.ban': {
        const liveChatId = deps.poller.currentLiveChatId;
        const userId = String(command.payload.userId ?? '');
        if (!liveChatId || !userId) {
          log.warn('mod.ban dropped — missing liveChatId or userId');
          return;
        }
        await insertLiveChatBan(deps.streamerAuth.youtube, liveChatId, userId, {
          type: 'permanent',
        });
        return;
      }

      case 'mod.unban': {
        const banId = String(command.payload.banId ?? '');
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
        const liveChatId = deps.poller.currentLiveChatId;
        const userId = String(command.payload.userId ?? '');
        const username = String(command.payload.username ?? userId);
        const durationSec = Number(command.payload.durationSec ?? 300);
        if (!liveChatId || !userId) {
          log.warn('mod.timeout dropped — missing liveChatId or userId');
          return;
        }
        await deps.banManager.timeoutUser(
          deps.streamerAuth,
          liveChatId,
          userId,
          username,
          durationSec,
        );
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
        // Self-only for now — unlike Twitch's getUserByName, resolving a mentioned display name
        // to a channelId needs a separate (quota-costlier) search.list call; source.userId is
        // already the channelId (see events.ts's normalizeChat), so the caller checking their
        // own account needs no extra lookup at all.
        const liveChatId = deps.poller.currentLiveChatId;
        const userId = String(command.payload.userId ?? '');
        const username = String(command.payload.username ?? userId);
        if (!liveChatId || !userId) {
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
              liveChatId,
              "Couldn't check account age right now — try again in a bit.",
            ),
          );
          return;
        }
        const message = created
          ? `${username}'s account is ${formatDuration(Date.now() - created.getTime())} old.`
          : `Could not look up ${username}'s account.`;
        deps.sendLimiter.enqueue(() =>
          insertLiveChatMessage(senderAuth.youtube, liveChatId, message),
        );
        return;
      }

      case 'stream.update_info': {
        const broadcastId = deps.poller.currentBroadcastId;
        if (!broadcastId) {
          log.warn('stream.update_info dropped — no active broadcast detected');
          return;
        }
        await updateStreamInfo(deps.streamerAuth.youtube, broadcastId, {
          title: command.payload.title as string | undefined,
          description: command.payload.description as string | undefined,
          categoryId: command.payload.categoryId as string | undefined,
        });
        return;
      }

      default:
        log.warn(`unhandled command type "${command.type}"`, { commandType: command.type });
    }
  };
}
