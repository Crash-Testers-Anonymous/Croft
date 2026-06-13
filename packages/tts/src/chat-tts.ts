/**
 * Chat TTS — reads chat messages aloud, gated by min user level, a blocked
 * word list, and max message length (spec's "Chat TTS" feature). Subscribes
 * to STREAM_EVENTS_CHANNEL directly (same channel core consumes) rather than
 * going through COMMANDS_CHANNEL, since this is triggered by inbound chat,
 * not an action-step dispatch.
 */
import type { Database } from '@streamtool/db';
import {
  createLogger,
  STREAM_EVENTS_CHANNEL,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { PlaybackQueue } from './queue.js';
import * as repo from './repo.js';
import { getCachedTtsSettings } from './settings-cache.js';

const log = createLogger('tts');

const USER_LEVEL_RANK: Record<UserLevel, number> = {
  everyone: 0,
  follower: 1,
  subscriber: 2,
  vip: 3,
  moderator: 4,
  broadcaster: 5,
};

export function subscribeToChatMessages(
  subscriber: Redis,
  db: Database,
  queue: PlaybackQueue,
): void {
  subscriber.subscribe(STREAM_EVENTS_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to events channel', { error: err });
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== STREAM_EVENTS_CHANNEL) return;
    let event: StreamEvent;
    try {
      const parsed = JSON.parse(message);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      event = parsed;
    } catch {
      return;
    }
    if (event.type !== 'chat.message') return;
    void handleChatMessage(event, db, queue).catch((err) =>
      log.error('chat TTS handling failed', { eventId: event.id, error: err }),
    );
  });
}

async function handleChatMessage(
  event: StreamEvent,
  db: Database,
  queue: PlaybackQueue,
): Promise<void> {
  const settings = await getCachedTtsSettings(db);
  if (!settings.chatTts.enabled) return;
  if (settings.chatTts.platforms && !settings.chatTts.platforms.includes(event.platform)) return;

  const text = String((event.data as Record<string, unknown>)?.text ?? '').trim();
  if (!text || text.length > settings.chatTts.maxMessageLength) return;

  const level = ((event.data as Record<string, unknown>)?.userLevel as UserLevel) ?? 'everyone';
  if (USER_LEVEL_RANK[level] < USER_LEVEL_RANK[settings.chatTts.minUserLevel]) return;

  const lower = text.toLowerCase();
  if (settings.chatTts.blockedWords.some((word) => word && lower.includes(word.toLowerCase()))) {
    return;
  }

  const profile = await repo.getVoiceProfile(db, event.platform, event.source.userId);

  queue.enqueue('tts', 'chat', {
    text,
    platform: event.platform,
    userId: event.source.userId,
    username: event.source.username,
    voiceId: profile?.voiceId,
    engine: profile?.engine,
  });
}
