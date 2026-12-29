/**
 * Maps YouTube Live Chat message resources to the normalized StreamEvent
 * schema (@streamtool/shared). Predictions/Polls/Hype Train have no YouTube
 * equivalent via the public API and are intentionally not mapped here.
 */
import type { StreamEvent, StreamEventSource, UserLevel } from '@streamtool/shared';
import { COMMAND_PREFIX } from './config.js';
import { isPostingChannel, type LiveChatMessageItem } from './youtube-api.js';

type UnpublishedEvent = Omit<StreamEvent, 'id' | 'timestamp'>;

const YOUTUBE_SOURCE: StreamEventSource = {
  userId: 'youtube',
  username: 'youtube',
  displayName: 'YouTube',
};

export function streamOnlineEvent(broadcast?: {
  id: string;
  title?: string;
  startedAt?: string;
}): UnpublishedEvent {
  const data = broadcast
    ? {
        title: broadcast.title,
        url: `https://www.youtube.com/watch?v=${broadcast.id}`,
        ...(broadcast.startedAt ? { startedAt: broadcast.startedAt } : {}),
      }
    : {};
  return { platform: 'youtube', type: 'stream.online', source: YOUTUBE_SOURCE, data };
}

export function streamOfflineEvent(): UnpublishedEvent {
  return { platform: 'youtube', type: 'stream.offline', source: YOUTUBE_SOURCE, data: {} };
}

/** YouTube has no separate login name: what viewers see and type is the display name, often with an
 * @ in front. `userId` keeps the channel ID. */
const nameOf = (person?: { channelId?: string | null; displayName?: string | null }) =>
  person?.displayName?.replace(/^@/, '') || person?.channelId;

function sourceFrom(item: LiveChatMessageItem): StreamEventSource {
  const author = item.authorDetails;
  return {
    userId: author?.channelId ?? 'unknown',
    username: nameOf(author) ?? 'unknown',
    displayName: author?.displayName ?? author?.channelId ?? 'unknown',
    avatarUrl: author?.profileImageUrl ?? undefined,
  };
}

/** conditions.ts's `userLevel` clause reads this off event.data — nothing populated it for
 * YouTube before, so a "moderator only" trigger (e.g. !alerts/!permit) silently never fired.
 * YouTube has no VIP or follower concept in chat author details, so those ranks never appear
 * here. */
function resolveUserLevel(author: LiveChatMessageItem['authorDetails']): UserLevel {
  if (!author) return 'everyone';
  if (author.isChatOwner) return 'broadcaster';
  if (author.isChatModerator) return 'moderator';
  if (author.isChatSponsor) return 'subscriber';
  return 'everyone';
}

/** Returns null for message types this connector intentionally doesn't emit as StreamEvents. */
export function mapLiveChatMessageToEvent(
  item: LiveChatMessageItem,
  context?: { liveChatId?: string; broadcastId?: string },
): UnpublishedEvent | null {
  const snippet = item.snippet;
  if (!snippet?.type) return null;
  const source = sourceFrom(item);
  const ctx = {
    ...(isPostingChannel(source.userId) ? { fromSelf: true } : {}),
    ...(context?.liveChatId ? { liveChatId: context.liveChatId } : {}),
    ...(context?.broadcastId ? { broadcastId: context.broadcastId } : {}),
    // A reconnect reads old messages again; this tells them from new ones.
    ...(snippet.publishedAt ? { sentAt: snippet.publishedAt } : {}),
  };

  switch (snippet.type) {
    case 'textMessageEvent': {
      const text = snippet.textMessageDetails?.messageText ?? '';
      const isCommand = text.startsWith(COMMAND_PREFIX);
      const userLevel = resolveUserLevel(item.authorDetails);
      if (!isCommand) {
        return {
          platform: 'youtube',
          type: 'chat.message',
          source,
          data: { text, messageId: item.id, userLevel, ...ctx },
          raw: item,
        };
      }
      const parts = text.slice(COMMAND_PREFIX.length).trim().split(/\s+/);
      return {
        platform: 'youtube',
        type: 'chat.command',
        source,
        data: {
          message: text,
          command: parts[0] ?? '',
          args: parts.slice(1),
          messageId: item.id,
          userLevel,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'superChatEvent': {
      const details = snippet.superChatDetails;
      return {
        platform: 'youtube',
        type: 'superchat',
        source,
        data: {
          kind: 'super_chat',
          amountMicros: details?.amountMicros,
          currency: details?.currency,
          amountDisplay: details?.amountDisplayString,
          tier: details?.tier,
          comment: details?.userComment,
          messageId: item.id,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'superStickerEvent': {
      const details = snippet.superStickerDetails;
      return {
        platform: 'youtube',
        type: 'superchat',
        source,
        data: {
          kind: 'super_sticker',
          amountMicros: details?.amountMicros,
          currency: details?.currency,
          amountDisplay: details?.amountDisplayString,
          tier: details?.tier,
          stickerId: details?.superStickerMetadata?.stickerId,
          messageId: item.id,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'newSponsorEvent': {
      const details = snippet.newSponsorDetails;
      return {
        platform: 'youtube',
        type: 'subscribe',
        source,
        data: {
          memberLevel: details?.memberLevelName,
          isUpgrade: details?.isUpgrade,
          messageId: item.id,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'memberMilestoneChatEvent': {
      const details = snippet.memberMilestoneChatDetails;
      return {
        platform: 'youtube',
        type: 'subscribe.milestone',
        source,
        data: {
          memberLevel: details?.memberLevelName,
          memberMonths: details?.memberMonth,
          message: details?.userComment,
          messageId: item.id,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'membershipGiftingEvent': {
      const details = snippet.membershipGiftingDetails;
      return {
        platform: 'youtube',
        type: 'gift',
        source,
        data: {
          giftCount: details?.giftMembershipsCount,
          memberLevel: details?.giftMembershipsLevelName,
          messageId: item.id,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'giftMembershipReceivedEvent': {
      const details = snippet.giftMembershipReceivedDetails;
      return {
        platform: 'youtube',
        type: 'subscribe.gift',
        source,
        data: {
          memberLevel: details?.memberLevelName,
          gifterChannelId: details?.gifterChannelId,
          messageId: item.id,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'messageDeletedEvent': {
      return {
        platform: 'youtube',
        type: 'message.delete',
        source,
        data: {
          deletedMessageId: snippet.messageDeletedDetails?.deletedMessageId,
          // The event's author is whoever removed the message.
          moderatorUsername: source.displayName,
          ...ctx,
        },
        raw: item,
      };
    }

    case 'userBannedEvent': {
      const details = snippet.userBannedDetails;
      const banned = details?.bannedUserDetails;
      return {
        platform: 'youtube',
        type: 'ban',
        source: {
          userId: banned?.channelId ?? source.userId,
          username: nameOf(banned) ?? source.username,
          displayName: banned?.displayName ?? source.displayName,
        },
        data: {
          banType: details?.banType,
          banDurationSeconds: details?.banDurationSeconds,
          // The event's author is the moderator; `source` above is the person banned.
          moderatorUsername: source.displayName,
          ...ctx,
        },
        raw: item,
      };
    }

    // chatEndedEvent / tombstone / pollEvent (deprecated) — not surfaced as StreamEvents;
    // chatEndedEvent specifically drives stream.offline detection in the poller.
    default:
      return null;
  }
}
