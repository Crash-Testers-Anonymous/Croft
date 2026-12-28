import { createLogger } from '@streamtool/shared';
import type { Redis } from 'ioredis';

// createRedisClients / publishEvent / publishCommand / subscribeToCommands moved to
// @streamtool/shared as part of docs/redis-streams-migration.md's Phase 0 (the wrapper used to be
// duplicated independently across every service's own redis.ts). Re-exported here so this file's
// other consumers (executor.ts, index.ts, plugins/builtin.ts, plugins/dispatch.ts, http.ts) don't
// need an import-path change on top of everything else in this diff.
//
// consumeEventsGroup / createRedisClient / EVENTS_DLQ_STREAM added for Phase 2 — index.ts uses
// createRedisClient() for a dedicated third connection (XREADGROUP's BLOCK can't share the
// publisher or subscriber connection, see consumeEventsGroup's own doc comment in
// @streamtool/shared) and consumeEventsGroup as the STREAM_EVENTS_STREAM consumer-group read
// loop. As of Phase 3, every other consumer (overlays, ai, tts) has also switched to their own
// consumeEventsGroup-backed consumer group — there is no pub/sub-based subscribeToEvents left
// anywhere in the codebase; see docs/redis-streams-migration.md Phase 3.
export {
  COMMANDS_CHANNEL,
  type ConsumeEventsGroupHandle,
  type ConsumeEventsGroupOptions,
  consumeEventsGroup,
  createRedisClient,
  createRedisClients,
  EVENTS_DLQ_STREAM,
  type OutboundCommand,
  publishCommand,
  publishEvent,
  resolveEventsConsumerName,
  type StreamEvent,
} from '@streamtool/shared';

const log = createLogger('core');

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
    if (err) log.error(`failed to subscribe to ${ACTIONS_CHANGED_CHANNEL}`, { error: err });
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
  /** The event that takes it. With `again` (a redelivery) its own earlier cooldown does not count. */
  owner = '1',
  again = false,
): Promise<boolean> {
  if (cooldownMs <= 0) return true;
  const key = `streamtool:cooldown:${triggerId}:${scope === 'per-user' ? (userId ?? '_') : '_'}`;
  const result = await redis.set(key, owner, 'PX', cooldownMs, 'NX');
  return result === 'OK' || (again && (await redis.get(key)) === owner);
}
