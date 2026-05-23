import {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  STREAM_EVENTS_CHANNEL,
  type StreamEvent,
} from '@streamtool/shared';
import { Redis } from 'ioredis';

export { COMMANDS_CHANNEL };

export function createRedisClients(url = process.env.REDIS_URL) {
  if (!url) throw new Error('REDIS_URL is not set.');
  // Separate connections for pub vs sub — ioredis puts a subscriber connection
  // into a mode where it can only run (P)SUBSCRIBE/(P)UNSUBSCRIBE commands.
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
    if (err) console.error(`[ai] failed to subscribe to ${STREAM_EVENTS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== STREAM_EVENTS_CHANNEL) return;
    try {
      onEvent(JSON.parse(message) as StreamEvent);
    } catch (err) {
      console.error('[ai] failed to parse StreamEvent from Redis:', err);
    }
  });
}

/** Commands and events share one pub/sub connection cleanly via separate channel names. */
export function subscribeToCommands(
  subscriber: Redis,
  onCommand: (command: OutboundCommand) => void,
): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error(`[ai] failed to subscribe to ${COMMANDS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    try {
      const command = JSON.parse(message) as OutboundCommand;
      if (command.target !== 'ai') return;
      onCommand(command);
    } catch (err) {
      console.error('[ai] failed to parse OutboundCommand from Redis:', err);
    }
  });
}
