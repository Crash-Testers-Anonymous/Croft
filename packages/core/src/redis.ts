import { STREAM_EVENTS_CHANNEL, type StreamEvent } from '@streamtool/shared';
import { Redis } from 'ioredis';

/** Outbound commands core dispatches to the connector/integration/tts/ai service that owns them. */
export const COMMANDS_CHANNEL = 'streamtool:commands';

export interface OutboundCommand {
  target: string; // 'twitch' | 'youtube' | 'tiktok' | 'integrations' | 'tts' | 'ai' | 'overlays'
  type: string; // e.g. 'chat.send', 'obs.command', 'mod.timeout'
  payload: Record<string, unknown>;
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

export function subscribeToEvents(subscriber: Redis, onEvent: (event: StreamEvent) => void): void {
  subscriber.subscribe(STREAM_EVENTS_CHANNEL, (err) => {
    if (err) {
      console.error(`[core] failed to subscribe to ${STREAM_EVENTS_CHANNEL}:`, err);
    }
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== STREAM_EVENTS_CHANNEL) return;
    try {
      onEvent(JSON.parse(message) as StreamEvent);
    } catch (err) {
      console.error('[core] failed to parse StreamEvent from Redis:', err);
    }
  });
}
