/**
 * Shared Redis pub/sub wrapper for `StreamEvent`/`OutboundCommand` traffic.
 *
 * Previously duplicated independently across packages/core, ai, overlays,
 * tts, integrations, twitch, and tiktok's own `redis.ts` files (see
 * docs/redis-streams-migration.md's Phase 0) — consolidated here so a
 * future transport change (Redis Streams, see that same doc's Phase 2) is
 * a one-file change instead of an eight-file one, and every consumer picks
 * it up by importing from @streamtool/shared rather than a hand-edited
 * local copy.
 *
 * Service-specific Redis usage (core's ACTIONS_CHANGED_CHANNEL cache-
 * invalidation ping and tryAcquireCooldown, tts's TTS_QUEUE_CHANNEL queue
 * state, integrations' webhook dedupe SET NX) stays local to those
 * packages — only the generic five functions (create clients, publish/
 * subscribe events, publish/subscribe commands) live here.
 */
import { Redis } from 'ioredis';
import {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  STREAM_EVENTS_CHANNEL,
  type StreamEvent,
} from './types.js';

export type { OutboundCommand, StreamEvent };
export { COMMANDS_CHANNEL, STREAM_EVENTS_CHANNEL };

/** Separate connections for pub vs sub — ioredis puts a subscriber connection into a mode
 * where it can only run (P)SUBSCRIBE/(P)UNSUBSCRIBE commands. */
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
    if (err) console.error(`failed to subscribe to ${STREAM_EVENTS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== STREAM_EVENTS_CHANNEL) return;
    try {
      onEvent(JSON.parse(message) as StreamEvent);
    } catch (err) {
      console.error('failed to parse StreamEvent from Redis:', err);
    }
  });
}

/** Commands and events share one pub/sub connection cleanly via separate channel names. */
export function subscribeToCommands(
  subscriber: Redis,
  onCommand: (command: OutboundCommand) => void,
): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error(`failed to subscribe to ${COMMANDS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    try {
      onCommand(JSON.parse(message) as OutboundCommand);
    } catch (err) {
      console.error('failed to parse OutboundCommand from Redis:', err);
    }
  });
}
