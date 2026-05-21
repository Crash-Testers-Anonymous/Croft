/** Publishes normalized StreamEvents — mirrors packages/core/src/redis.ts's publishEvent, duplicated locally since core isn't a dependency of this service (see commands.ts for the same note on COMMANDS_CHANNEL). */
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
