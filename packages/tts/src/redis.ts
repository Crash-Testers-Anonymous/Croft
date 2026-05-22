/**
 * Mirrors packages/core/src/redis.ts's helpers, duplicated locally since
 * core isn't a dependency of this service (same convention as
 * packages/twitch/src/redis.ts and packages/youtube's command handling).
 */
import { COMMANDS_CHANNEL, type OutboundCommand, TTS_QUEUE_CHANNEL } from '@streamtool/shared';
import { Redis } from 'ioredis';
import type { NowPlaying, QueueState } from './queue.js';

/** Lightweight live-view payload for TTS_QUEUE_CHANNEL — the full pending array (with each item's payload/text) is a GET /queue away and isn't worth pushing on every enqueue during a raid. */
export interface QueueSummary {
  current: NowPlaying | null;
  pendingCount: number;
  droppedCount: number;
}

export function toQueueSummary(state: QueueState): QueueSummary {
  return {
    current: state.current,
    pendingCount: state.pending.length,
    droppedCount: state.droppedCount,
  };
}

export function createRedisClients(url = process.env.REDIS_URL) {
  if (!url) throw new Error('REDIS_URL is not set.');
  const publisher = new Redis(url);
  const subscriber = new Redis(url);
  return { publisher, subscriber };
}

export async function publishCommand(publisher: Redis, command: OutboundCommand): Promise<void> {
  await publisher.publish(COMMANDS_CHANNEL, JSON.stringify(command));
}

export async function publishQueueUpdate(publisher: Redis, summary: QueueSummary): Promise<void> {
  await publisher.publish(TTS_QUEUE_CHANNEL, JSON.stringify(summary));
}

export { COMMANDS_CHANNEL, TTS_QUEUE_CHANNEL };
