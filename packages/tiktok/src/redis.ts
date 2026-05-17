import { STREAM_EVENTS_CHANNEL } from '@streamtool/shared';
import { Redis } from 'ioredis';
import type { UnsentStreamEvent } from './normalize.js';

export function createPublisher(url = process.env.REDIS_URL): Redis {
  if (!url) throw new Error('REDIS_URL is not set.');
  return new Redis(url);
}

export async function publishEvent(publisher: Redis, event: UnsentStreamEvent): Promise<void> {
  const full = { ...event, id: crypto.randomUUID(), timestamp: new Date().toISOString() };
  await publisher.publish(STREAM_EVENTS_CHANNEL, JSON.stringify(full));
}
