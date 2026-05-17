/**
 * Maps YouTube Live Chat message resources to the normalized StreamEvent
 * schema (@streamtool/shared). Predictions/Polls/Hype Train have no YouTube
 * equivalent via the public API and are intentionally not mapped here.
 */
import type { StreamEvent, StreamEventSource } from '@streamtool/shared';
import { COMMAND_PREFIX } from './config.js';
import type { LiveChatMessageItem } from './youtubeApi.js';

type UnpublishedEvent = Omit<StreamEvent, 'id' | 'timestamp'>;

const YOUTUBE_SOURCE: StreamEventSource = {
  userId: 'youtube',
  username: 'youtube',
  displayName: 'YouTube',
};

export function streamOnlineEvent(): UnpublishedEvent {
  return { platform: 'youtube', type: 'stream.online', source: YOUTUBE_SOURCE, data: {} };
}

export function streamOfflineEvent(): UnpublishedEvent {
  return { platform: 'youtube', type: 'stream.offline', source: YOUTUBE_SOURCE, data: {} };
}

function sourceFrom(item: LiveChatMessageItem): StreamEventSource {
  const author = item.authorDetails;
  return {
    userId: author?.channelId ?? 'unknown',
    username: author?.channelId ?? 'unknown',
    displayName: author?.displayName ?? author?.channelId ?? 'unknown',
    avatarUrl: author?.profileImageUrl,
  };
}

/** Returns null for message types this connector intentionally doesn't emit as StreamEvents. */
export function mapLiveChatMessageToEvent(item: LiveChatMessageItem): UnpublishedEvent | null {
  const snippet = item.snippet;
  if (!snippet?.type) return null;
  const source = sourceFrom(item);

  switch (snippet.type) {
    case 'textMessageEvent': {
      const details = snippet.textMessageDetails as { messageText?: string } | undefined;
      const text = details?.messageText ?? '';
      const isCommand = text.startsWith(COMMAND_PREFIX);
      if (!isCommand) {
        return {
          platform: 'youtube',
          type: 'chat.message',
          source,
          data: { message: text, messageId: item.id },
          raw: item,
        };
      }
      const parts = text.slice(COMMAND_PREFIX.length).trim().split(/\s+/);
      return {
        platform: 'youtube',
        type: 'chat.command',
        source,
        data: { message: text, command: parts[0] ?? '', args: parts.slice(1), messageId: item.id },
        raw: item,
      };
    }

    case 'superChatEvent': {
      const details = snippet.superChatDetails as
        | {
            amountMicros?: string;
            currency?: string;
            amountDisplayString?: string;
            tier?: number;
            userComment?: string;
          }
        | undefined;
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
        },
        raw: item,
      };
    }

    case 'superStickerEvent': {
      const details = snippet.superStickerDetails as
        | {
            amountMicros?: string;
            currency?: string;
            amountDisplayString?: string;
            tier?: number;
            superSticker?: { stickerId?: string };
          }
        | undefined;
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
          stickerId: details?.superSticker?.stickerId,
          messageId: item.id,
        },
        raw: item,
      };
    }

    case 'newSponsorEvent': {
      const details = snippet.newSponsorDetails as
        | { memberLevelName?: string; isUpgrade?: boolean }
        | undefined;
      return {
        platform: 'youtube',
        type: 'subscribe',
        source,
        data: {
          memberLevel: details?.memberLevelName,
          isUpgrade: details?.isUpgrade,
          messageId: item.id,
        },
        raw: item,
      };
    }

    case 'memberMilestoneChatEvent': {
      const details = snippet.memberMilestoneChatDetails as
        | { memberLevelName?: string; memberMonth?: number; userComment?: string }
        | undefined;
      return {
        platform: 'youtube',
        type: 'subscribe.milestone',
        source,
        data: {
          memberLevel: details?.memberLevelName,
          memberMonths: details?.memberMonth,
          message: details?.userComment,
          messageId: item.id,
        },
        raw: item,
      };
    }

    case 'membershipGiftingEvent': {
      const details = snippet.membershipGiftingDetails as
        | { giftMembershipsCount?: number; giftMembershipsLevelName?: string }
        | undefined;
      return {
        platform: 'youtube',
        type: 'gift',
        source,
        data: {
          giftCount: details?.giftMembershipsCount,
          memberLevel: details?.giftMembershipsLevelName,
          messageId: item.id,
        },
        raw: item,
      };
    }

    case 'giftMembershipReceivedEvent': {
      const details = snippet.giftMembershipReceivedDetails as
        | { memberLevelName?: string; gifterChannelId?: string }
        | undefined;
      return {
        platform: 'youtube',
        type: 'subscribe.gift',
        source,
        data: {
          memberLevel: details?.memberLevelName,
          gifterChannelId: details?.gifterChannelId,
          messageId: item.id,
        },
        raw: item,
      };
    }

    case 'messageDeletedEvent': {
      const details = snippet.messageDeletedDetails as { deletedMessageId?: string } | undefined;
      return {
        platform: 'youtube',
        type: 'message.delete',
        source,
        data: { deletedMessageId: details?.deletedMessageId },
        raw: item,
      };
    }

    case 'userBannedEvent': {
      const details = snippet.userBannedDetails as
        | {
            banType?: string;
            banDurationSeconds?: string;
            bannedUserDetails?: { channelId?: string; displayName?: string };
          }
        | undefined;
      const banned = details?.bannedUserDetails;
      return {
        platform: 'youtube',
        type: 'ban',
        source: {
          userId: banned?.channelId ?? source.userId,
          username: banned?.channelId ?? source.username,
          displayName: banned?.displayName ?? source.displayName,
        },
        data: { banType: details?.banType, banDurationSeconds: details?.banDurationSeconds },
        raw: item,
      };
    }

    // chatEndedEvent / tombstone / pollEvent (deprecated) — not surfaced as StreamEvents;
    // chatEndedEvent specifically drives stream.offline detection in the poller.
    default:
      return null;
  }
}
