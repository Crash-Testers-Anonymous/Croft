/**
 * The integrations service's own reader of the event stream (its own consumer group, so core is
 * unaffected) and the timers behind go-live posts and the Discord mirror.
 */
import type { Database } from '@streamtool/db';
import {
  consumeEventsGroup,
  createLogger,
  createRedisClient,
  resolveEventsConsumerName,
  type StreamEvent,
} from '@streamtool/shared';
import { handleStreamEvent, tick } from './golive.js';

const log = createLogger('integrations').child({ module: 'social' });

const GOLIVE_TICK_MS = 5_000;

/** Runs one call at a time, so two platforms going live together cannot plan two posts. */
export function serial() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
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

export function startSocial(db: Database): () => Promise<void> {
  const redis = createRedisClient();
  const golive = serial();

  const group = consumeEventsGroup({
    redis,
    groupName: process.env.INTEGRATIONS_EVENTS_CONSUMER_GROUP ?? 'integrations-consumers',
    consumerName: resolveEventsConsumerName('INTEGRATIONS_CONSUMER_NAME'),
    logger: log,
    onEvent: async (event: StreamEvent) => {
      await golive(() => handleStreamEvent(db, event)).catch((err) =>
        log.error('go-live tracking failed', { eventId: event.id, error: err }),
      );
    },
  });
  group.done.catch((err) => log.error('events consumer stopped', { error: err }));

  const stopTick = every(GOLIVE_TICK_MS, 'go-live tick', () => golive(() => tick(db)));

  return async () => {
    stopTick();
    group.stop();
    await group.done.catch(() => {});
    redis.disconnect();
  };
}
