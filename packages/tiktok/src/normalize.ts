import type { EventType, StreamEvent, StreamEventSource } from '@streamtool/shared';
import type {
  TikTokChatEvent,
  TikTokFollowEvent,
  TikTokGiftEvent,
  TikTokShareEvent,
  TikTokUser,
  TikTokViewerJoinEvent,
} from './adapter.js';

export type UnsentStreamEvent = Omit<StreamEvent, 'id' | 'timestamp'>;

function source(user: TikTokUser): StreamEventSource {
  return {
    userId: user.userId,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  };
}

const internalSource: StreamEventSource = {
  userId: 'tiktok',
  username: 'tiktok',
  displayName: 'TikTok',
};

function build(
  type: EventType,
  src: StreamEventSource,
  data: Record<string, unknown>,
  raw?: unknown,
): UnsentStreamEvent {
  return { platform: 'tiktok', type, source: src, data, raw };
}

export function normalizeChat(event: TikTokChatEvent): UnsentStreamEvent {
  const text = event.content.trim();
  const isCommand = text.startsWith('!');
  // Mirrors packages/twitch/src/chat.ts's exact command/args split — core's trigger matching
  // (conditions.ts's extractField with field: 'command') reads event.data.command directly and
  // is platform-agnostic, so every platform's chat.command event needs this same shape. This was
  // previously missing entirely on TikTok: every chat.command trigger (built-in or user-created)
  // silently never matched on TikTok, since there was no `command` field to match against.
  const [commandName, ...args] = isCommand ? text.slice(1).split(' ') : [];
  return build(isCommand ? 'chat.command' : 'chat.message', source(event.user), {
    ...(isCommand ? { command: commandName, args, rawText: text } : { text: event.content }),
    ...(event.msgId ? { messageId: event.msgId } : {}),
  });
}

export function normalizeGift(event: TikTokGiftEvent): UnsentStreamEvent {
  return build('gift', source(event.user), {
    giftId: event.giftId,
    giftName: event.giftName,
    diamondCount: event.diamondCount,
    repeatCount: event.repeatCount,
    ...(event.msgId ? { messageId: event.msgId } : {}),
  });
}

export function normalizeFollow(event: TikTokFollowEvent): UnsentStreamEvent {
  return build('follow', source(event.user), event.msgId ? { messageId: event.msgId } : {});
}

export function normalizeShare(event: TikTokShareEvent): UnsentStreamEvent {
  return build('share', source(event.user), {});
}

export function normalizeLike(userForKey: TikTokUser, likeCount: number): UnsentStreamEvent {
  return build('like', source(userForKey), { likeCount });
}

export function normalizeViewerJoin(event: TikTokViewerJoinEvent): UnsentStreamEvent {
  return build('viewer.join', source(event.user), {});
}

export function normalizeViewerCount(viewerCount: number): UnsentStreamEvent {
  return build('viewer.count', internalSource, { viewerCount });
}

export function normalizeStreamOnline(): UnsentStreamEvent {
  return build('stream.online', internalSource, {});
}

export function normalizeStreamOffline(reason?: string): UnsentStreamEvent {
  return build('stream.offline', internalSource, reason ? { reason } : {});
}
