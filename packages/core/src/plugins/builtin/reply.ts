/**
 * Chat replies for the captions/lights/now-playing steps. sendChatMessage (shared.ts) routes by
 * CONNECTOR_BY_PLATFORM, which has no Kick entry; TikTok has no way to send chat at all.
 */
import type { Platform, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { publishCommand } from '../../redis.js';

const CHAT_TARGETS: Partial<Record<Platform, string>> = {
  twitch: 'twitch',
  youtube: 'youtube',
  kick: 'kick',
};

export const canSendChat = (platform: Platform) => Object.hasOwn(CHAT_TARGETS, platform);

/** What a connector needs besides the message to reply where the event came from. */
export function chatContext(event: StreamEvent): { liveChatId?: string; broadcastId?: string } {
  const data = (event.data ?? {}) as { liveChatId?: string; broadcastId?: string };
  return { liveChatId: data.liveChatId, broadcastId: data.broadcastId };
}

export async function reply(publisher: Redis, event: StreamEvent, message: string): Promise<void> {
  const target = CHAT_TARGETS[event.platform];
  if (!target) return;
  await publishCommand(publisher, {
    target,
    type: 'chat.send',
    payload: { message, text: message, ...chatContext(event) },
  });
}
