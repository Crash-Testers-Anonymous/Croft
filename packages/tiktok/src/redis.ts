import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { UnsentStreamEvent } from './normalize.js';

export async function publishEvent(publisher: Redis, event: UnsentStreamEvent): Promise<void> {
  const full = { ...event, id: crypto.randomUUID(), timestamp: new Date().toISOString() };
  await publisher.publish(STREAM_EVENTS_CHANNEL, JSON.stringify(full));
}
