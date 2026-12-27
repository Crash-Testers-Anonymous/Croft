/**
 * The integrations service's own reader of the event stream (its own consumer group, so core is
 * unaffected) and the timers behind go-live posts and the Discord mirror.
 */
import type { Database } from '@streamtool/db';
import {
  consumeEventsGroup,
  createLogger,
  createRedisClient,
  EVENTS_DEDUP_KEY_PREFIX,
  resolveEventsConsumerName,
  type StreamEvent,
} from '@streamtool/shared';
import type { LoadedIntegration } from '../registry.js';
import { handleStreamEvent, tick } from './golive.js';
import { createMirror } from './mirror.js';

const log = createLogger('integrations').child({ module: 'social' });

const GOLIVE_TICK_MS = 5_000;
// One message per tick keeps well inside Discord's per-channel and per-webhook limits.
const MIRROR_FLUSH_MS = 2_500;

/** Runs one call at a time, so two platforms going live together cannot plan two posts. */
export function serial() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
}

/**
 * A failure leaves the event unacknowledged, so the group delivers it again. The consumer has
 * already marked it as seen, and would skip the redelivery, so that mark is taken back first.
 */
export async function retryable(
  redis: { del(key: string): Promise<unknown> },
  groupName: string,
  event: StreamEvent,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    await redis.del(`${EVENTS_DEDUP_KEY_PREFIX}${groupName}:${event.id}`);
    throw err;
  }
}

/** Repeats `fn`, never overlapping itself. Returns a stop function. */
function every(ms: number, name: string, fn: () => Promise<void>): () => void {
  let timer: NodeJS.Timeout;
  let stopped = false;
  const run = () => {
    fn()
      .catch((err) => log.error(`${name} failed`, { error: err }))
      .finally(() => {
        if (!stopped) timer = setTimeout(run, ms);
      });
  };
  timer = setTimeout(run, ms);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function startSocial(db: Database, integrations: LoadedIntegration[]): () => Promise<void> {
  const redis = createRedisClient();
  const golive = serial();
  const queue = serial();
  const mirror = createMirror(db, () => integrations.find((i) => i.name === 'discord'));

  const groupName = process.env.INTEGRATIONS_EVENTS_CONSUMER_GROUP ?? 'integrations-consumers';
  const group = consumeEventsGroup({
    redis,
    groupName,
    consumerName: resolveEventsConsumerName('INTEGRATIONS_CONSUMER_NAME'),
    logger: log,
    onEvent: async (event: StreamEvent) => {
      await queue(() => mirror.add(event)).catch((err) =>
        log.error('discord mirror failed to queue', { eventId: event.id, error: err }),
      );
      await retryable(redis, groupName, event, () => golive(() => handleStreamEvent(db, event)));
    },
  });
  group.done.catch((err) => log.error('events consumer stopped', { error: err }));

  const stopTick = every(GOLIVE_TICK_MS, 'go-live tick', () => golive(() => tick(db)));

  const stopMirror = every(MIRROR_FLUSH_MS, 'discord mirror', () => queue(() => mirror.flush()));

  return async () => {
    stopTick();
    stopMirror();
    group.stop();
    await group.done.catch(() => {});
    redis.disconnect();
  };
}
