import {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  STREAM_EVENTS_CHANNEL,
  type StreamEvent,
} from '@streamtool/shared';
import { Redis } from 'ioredis';

export function createRedisClients(url = process.env.REDIS_URL) {
  if (!url) throw new Error('REDIS_URL is not set.');
  const eventsSubscriber = new Redis(url);
  const commandsSubscriber = new Redis(url);
  return { eventsSubscriber, commandsSubscriber };
}

export function subscribeToEvents(subscriber: Redis, onEvent: (event: StreamEvent) => void): void {
  subscriber.subscribe(STREAM_EVENTS_CHANNEL, (err) => {
    if (err) console.error(`[overlays] failed to subscribe to ${STREAM_EVENTS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== STREAM_EVENTS_CHANNEL) return;
    try {
      onEvent(JSON.parse(message) as StreamEvent);
    } catch (err) {
      console.error('[overlays] failed to parse StreamEvent from Redis:', err);
    }
  });
}

/** overlay.trigger commands (from the core action-step of the same name) are how the rest of
 * the system pushes ad-hoc events to overlay clients — e.g. a future media-queue play command. */
export function subscribeToCommands(
  subscriber: Redis,
  onCommand: (command: OutboundCommand) => void,
): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error(`[overlays] failed to subscribe to ${COMMANDS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    try {
      const command = JSON.parse(message) as OutboundCommand;
      if (command.target !== 'overlays') return;
      onCommand(command);
    } catch (err) {
      console.error('[overlays] failed to parse OutboundCommand from Redis:', err);
    }
  });
}
