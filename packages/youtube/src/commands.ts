/**
 * Handles OutboundCommands core dispatches with target='youtube'. This
 * service owns every direct YouTube API call, inbound and outbound — core
 * never talks to YouTube directly.
 */
import { type Database, finishTitleResult } from '@streamtool/db';
import { createLogger, formatDuration, type OutboundCommand } from '@streamtool/shared';
import type { BanManager } from './ban-manager.js';
import type { GoogleAccountAuth } from './google-auth.js';
import type { YoutubeChatPoller } from './poller.js';
import type { ChatSendLimiter } from './rate-limiter.js';
import { addCroftBroadcasts, getDashboardSettingsRow, setShortsBroadcastId } from './repo.js';
import {
  applyTitle,
  type CroftBroadcast,
  listBroadcasts,
  retitleLive,
  type TitleOptions,
} from './title.js';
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

  // Title pushes run one at a time, so two clicks cannot create two broadcasts.
  let titleQueue: Promise<void> = Promise.resolve();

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

      case 'youtube.broadcasts': {
        if (deps.db) await runTitle(deps.db, deps.streamerAuth, command);
        return;
      }

      case 'stream.update_info': {
        // batchId: a title push from the dashboard, which also covers scheduled broadcasts.
        if (command.payload.batchId && deps.db) {
          const db = deps.db;
          const run = titleQueue.then(() => runTitle(db, deps.streamerAuth, command));
          // A failed push must not stop the ones behind it.
          titleQueue = run.catch(() => undefined);
          await run;
          return;
        }
        const broadcastIds = deps.poller.currentBroadcastIds;
        if (broadcastIds.length === 0) {
          log.warn('stream.update_info dropped — no active broadcast detected');
          return;
        }

        const baseTitle = command.payload.title as string | undefined;
        const description = command.payload.description as string | undefined;
        const categoryId = command.payload.categoryId as string | undefined;

        let titleFor: ((id: string) => string) | undefined;
        if (baseTitle !== undefined && deps.db) {
          try {
            const settings = await getDashboardSettingsRow(deps.db);
            titleFor = await retitleLive(
              deps.streamerAuth.youtube,
              baseTitle,
              verticalSettings(settings),
            );
          } catch (err) {
            log.error('stream.update_info: could not tell the vertical broadcast apart', {
              error: err,
            });
          }
        }

        for (const bId of broadcastIds) {
          await updateStreamInfo(deps.streamerAuth.youtube, bId, {
            title: titleFor?.(bId) ?? baseTitle,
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

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** How the saved settings tell the vertical broadcast apart and name it. */
function verticalSettings(settings: Record<string, unknown>) {
  return {
    verticalBroadcastId: text(settings.youtubeShortsBroadcastId),
    verticalStreamId: text(settings.youtubeVerticalStreamId),
    croft: Array.isArray(settings.youtubeCroftBroadcasts)
      ? (settings.youtubeCroftBroadcasts as CroftBroadcast[])
      : [],
    verticalPrefix: text(settings.youtubeVerticalPrefix),
    verticalSuffix: text(settings.youtubeVerticalSuffix),
  };
}

async function runTitle(
  db: Database,
  auth: GoogleAccountAuth,
  command: OutboundCommand,
): Promise<void> {
  const batchId = String(command.payload.batchId ?? '');
  if (!batchId) return;
  try {
    const settings = await getDashboardSettingsRow(db);
    const vertical = verticalSettings(settings);
    const report =
      command.type === 'youtube.broadcasts'
        ? await listBroadcasts(auth.youtube, vertical)
        : await applyTitle(auth.youtube, {
            ...(command.payload.youtube as Partial<TitleOptions> | undefined),
            ...vertical,
            title: String(command.payload.title ?? ''),
          });
    await addCroftBroadcasts(db, report.created ?? []);
    if (report.newVerticalBroadcastId) {
      await setShortsBroadcastId(db, report.newVerticalBroadcastId);
    }
    await finishTitleResult(db, batchId, 'youtube', {
      status: report.status,
      detail: report.detail,
      data: report.data,
    });
  } catch (err) {
    log.error('youtube title push failed', { error: err });
    await finishTitleResult(db, batchId, 'youtube', {
      status: 'failed',
      detail: (err as Error).message,
    });
  }
}
