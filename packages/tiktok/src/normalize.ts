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
  const isCommand = event.content.trim().startsWith('!');
  return build(isCommand ? 'chat.command' : 'chat.message', source(event.user), {
    message: event.content,
  });
}

export function normalizeGift(event: TikTokGiftEvent): UnsentStreamEvent {
  return build('gift', source(event.user), {
    giftId: event.giftId,
    giftName: event.giftName,
    diamondCount: event.diamondCount,
    repeatCount: event.repeatCount,
  });
}

export function normalizeFollow(event: TikTokFollowEvent): UnsentStreamEvent {
  return build('follow', source(event.user), {});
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
