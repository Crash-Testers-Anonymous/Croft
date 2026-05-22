/** Publishes normalized StreamEvents — mirrors packages/twitch/src/redis.ts, duplicated locally for the same reason (see that file's note). */
import { STREAM_EVENTS_CHANNEL, type StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';

export async function publishEvent(
  publisher: Redis,
  event: Omit<StreamEvent, 'id' | 'timestamp'>,
): Promise<void> {
  const full: StreamEvent = {
    ...event,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  };
  await publisher.publish(STREAM_EVENTS_CHANNEL, JSON.stringify(full));
}
