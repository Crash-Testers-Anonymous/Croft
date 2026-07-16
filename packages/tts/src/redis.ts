/**
 * Queue-specific Redis usage stays local (TTS_QUEUE_CHANNEL publish, QueueSummary shape) —
 * only the generic createRedisClients/publishCommand moved to @streamtool/shared as part of
 * docs/redis-streams-migration.md's Phase 0 (this file used to duplicate them locally, per the
 * note that used to live here about core not being a dependency of this service).
 */
import {
  createRedisClient,
  createRedisClients,
  publishCommand,
  TTS_QUEUE_CHANNEL,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { NowPlaying, QueueState } from './queue.js';

export { COMMANDS_CHANNEL, TTS_QUEUE_CHANNEL } from '@streamtool/shared';
export { createRedisClient, createRedisClients, publishCommand };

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

export async function publishQueueUpdate(publisher: Redis, summary: QueueSummary): Promise<void> {
  await publisher.publish(TTS_QUEUE_CHANNEL, JSON.stringify(summary));
}
