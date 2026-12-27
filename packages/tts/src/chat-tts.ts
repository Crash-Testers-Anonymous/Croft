/**
 * Chat TTS — reads chat messages aloud, gated by min user level, a blocked
 * word list, and max message length (spec's "Chat TTS" feature). Consumes
 * the shared events stream (same stream core's own action engine reads,
 * via its own separate consumer group — see startChatTtsConsumer's doc
 * comment below) rather than going through COMMANDS_CHANNEL, since this is
 * triggered by inbound chat, not an action-step dispatch.
 */
import type { Database } from '@streamtool/db';
import {
  type ConsumeEventsGroupHandle,
  consumeEventsGroup,
  createLogger,
  intEnv,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { isTtsPaused } from './pause-gate.js';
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

/**
 * Starts a dedicated Streams consumer-group loop for chat TTS, filtering to `chat.message`
 * events. Own consumer group ('tts-chat-consumers' by default), separate from core's
 * 'core-consumers' — Redis Streams consumer groups track delivery independently per group, so
 * this gets every stream entry delivered to IT exactly once regardless of what core (a different
 * group) has already read/acked. This is what makes chat TTS's consumption independent of core:
 * core being down/slow/restarting has no effect on whether chat TTS keeps working, and vice
 * versa — the previous pub/sub-based direct STREAM_EVENTS_CHANNEL subscription had no such
 * isolation (a chat message published while this process wasn't running was simply lost, with no
 * group/PEL/redelivery to recover it).
 *
 * `redis` must be a dedicated, non-pub/sub connection — see consumeEventsGroup's own doc comment
 * in @streamtool/shared's redis-bus.ts for why (XREADGROUP's BLOCK occupies the connection).
 */
export function startChatTtsConsumer(
  redis: Redis,
  db: Database,
  queue: PlaybackQueue,
): ConsumeEventsGroupHandle {
  const groupName = process.env.TTS_CHAT_EVENTS_CONSUMER_GROUP ?? 'tts-chat-consumers';
  const consumerName = `${process.env.HOSTNAME ?? 'tts'}-${process.pid}`;
  const handle = consumeEventsGroup({
    redis,
    groupName,
    consumerName,
    logger: log,
    blockMs: intEnv('TTS_CHAT_EVENTS_BLOCK_MS', 5000),
    count: intEnv('TTS_CHAT_EVENTS_READ_COUNT', 32),
    claimIdleMs: intEnv('TTS_CHAT_EVENTS_CLAIM_IDLE_MS', 30_000),
    claimIntervalMs: intEnv('TTS_CHAT_EVENTS_CLAIM_INTERVAL_MS', 30_000),
    claimBatchSize: intEnv('TTS_CHAT_EVENTS_CLAIM_BATCH', 50),
    maxDeliveries: intEnv('TTS_CHAT_EVENTS_MAX_DELIVERIES', 5),
    async onEvent(event) {
      if (event.type !== 'chat.message') return;
      // Caught (not rethrown) so this resolves either way — a failed chat-TTS enqueue is a
      // "handled failure" per the same convention core's own onInboundEvent uses (see
      // consumeEventsGroup's doc comment): still acked, not redelivered, since retrying a
      // late chat-TTS line after the fact wouldn't be meaningful (the moment's already passed).
      try {
        await handleChatMessage(event, db, queue);
      } catch (err) {
        log.error('chat TTS handling failed', { eventId: event.id, error: err });
      }
    },
  });
  log.info('consuming streamtool:events:stream via consumer group (chat TTS)', {
    group: groupName,
    consumer: consumerName,
  });
  return handle;
}

async function handleChatMessage(
  event: StreamEvent,
  db: Database,
  queue: PlaybackQueue,
): Promise<void> {
  const settings = await getCachedTtsSettings(db);
  if (!settings.chatTts.enabled || isTtsPaused()) return;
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
