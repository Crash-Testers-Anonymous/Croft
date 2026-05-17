/**
 * Handles OutboundCommands core dispatches with target='youtube'. This
 * service owns every direct YouTube API call, inbound and outbound — core
 * never talks to YouTube directly.
 */
import type { OutboundCommand } from '@streamtool/shared';
import type { BanManager } from './banManager.js';
import type { GoogleAccountAuth } from './googleAuth.js';
import type { YoutubeChatPoller } from './poller.js';
import type { ChatSendLimiter } from './rateLimiter.js';
import {
  deleteLiveChatMessage,
  insertLiveChatBan,
  insertLiveChatMessage,
  updateStreamInfo,
} from './youtubeApi.js';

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
          console.warn('[youtube] chat.send dropped — no active live chat or empty message');
          return;
        }
        deps.sendLimiter.enqueue(async () => {
          const token = await senderAuth.getAccessToken();
          await insertLiveChatMessage(token, liveChatId, message);
        });
        return;
      }

      case 'mod.ban': {
        const liveChatId = deps.poller.currentLiveChatId;
        const userId = String(command.payload.userId ?? '');
        if (!liveChatId || !userId) {
          console.warn('[youtube] mod.ban dropped — missing liveChatId or userId');
          return;
        }
        const token = await deps.streamerAuth.getAccessToken();
        await insertLiveChatBan(token, liveChatId, userId, { type: 'permanent' });
        return;
      }

      case 'mod.unban': {
        const banId = String(command.payload.banId ?? '');
        if (!banId) {
          console.warn(
            '[youtube] mod.unban requires payload.banId — YouTube has no lookup-ban-by-user endpoint, ' +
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
          console.warn('[youtube] mod.timeout dropped — missing liveChatId or userId');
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
          console.warn('[youtube] mod.delete_message dropped — missing messageId');
          return;
        }
        const token = await deps.streamerAuth.getAccessToken();
        await deleteLiveChatMessage(token, messageId);
        return;
      }

      case 'stream.update_info': {
        const broadcastId = deps.poller.currentBroadcastId;
        if (!broadcastId) {
          console.warn('[youtube] stream.update_info dropped — no active broadcast detected');
          return;
        }
        const token = await deps.streamerAuth.getAccessToken();
        await updateStreamInfo(token, broadcastId, {
          title: command.payload.title as string | undefined,
          description: command.payload.description as string | undefined,
          categoryId: command.payload.categoryId as string | undefined,
        });
        return;
      }

      default:
        console.warn(`[youtube] unhandled command type "${command.type}"`);
    }
  };
}
