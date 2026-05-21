import {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  STREAM_EVENTS_CHANNEL,
  type StreamEvent,
} from '@streamtool/shared';
import { Redis } from 'ioredis';

export type { OutboundCommand };
export { COMMANDS_CHANNEL };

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

// --- Action cache invalidation (see repo.ts) ---
//
// The HTTP write paths invalidate their own process's in-memory cache
// directly; this channel is what makes a write against one `core` replica's
// REST API also invalidate every OTHER replica's cache, instead of them
// serving stale actions/triggers/steps until they happen to restart.

const ACTIONS_CHANGED_CHANNEL = 'streamtool:core:actions-changed';

export async function publishActionsChanged(publisher: Redis): Promise<void> {
  await publisher.publish(ACTIONS_CHANGED_CHANNEL, '1');
}

export function subscribeToActionsChanged(subscriber: Redis, onChange: () => void): void {
  subscriber.subscribe(ACTIONS_CHANGED_CHANNEL, (err) => {
    if (err) console.error(`[core] failed to subscribe to ${ACTIONS_CHANGED_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel) => {
    if (channel === ACTIONS_CHANGED_CHANNEL) onChange();
  });
}

// --- Cooldowns ---
//
// Previously backed by a read-then-write against the `variables` table:
// racy under concurrent events (two events arriving together could both
// observe "not on cooldown"), and it wrote a Postgres row on every single
// trigger match — write amplification on the hottest path in the system.
// SET…NX is an atomic check-and-set, and Redis TTLs mean there's nothing to
// clean up afterward either.

export async function tryAcquireCooldown(
  redis: Redis,
  triggerId: number,
  scope: 'global' | 'per-user',
  userId: string | undefined,
  cooldownMs: number,
): Promise<boolean> {
  if (cooldownMs <= 0) return true;
  const key = `streamtool:cooldown:${triggerId}:${scope === 'per-user' ? (userId ?? '_') : '_'}`;
  const result = await redis.set(key, '1', 'PX', cooldownMs, 'NX');
  return result === 'OK';
}
