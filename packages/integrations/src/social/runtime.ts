/**
 * The integrations service's own reader of the event stream (its own consumer group, so core is
 * unaffected) and the timers behind go-live posts and the Discord mirror.
 */
import type { Database } from '@streamtool/db';
import {
  type ConsumeEventsGroupOptions,
  consumeEventsGroup,
  createLogger,
  createRedisClient,
  resolveEventsConsumerName,
  type StreamEvent,
  tally,
} from '@streamtool/shared';
import type { LoadedIntegration } from '../registry.js';
import { handleStreamEvent, tick } from './golive.js';
import { createMirror, mirrorTarget } from './mirror.js';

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

export function startSocial(
  db: Database,
  integrations: LoadedIntegration[],
  reader: Partial<ConsumeEventsGroupOptions> = {},
): () => Promise<void> {
  const redis = createRedisClient();
  const golive = serial();
  const queue = serial();
  const discord = () => integrations.find((i) => i.name === 'discord');
  const mirror = createMirror(db, discord);
  const countLateLine = tally((lines) =>
    log.warn('chat lines came late and were not mirrored', { lines }),
  );

  const group = consumeEventsGroup({
    redis,
    groupName: process.env.INTEGRATIONS_EVENTS_CONSUMER_GROUP ?? 'integrations-consumers',
    consumerName: resolveEventsConsumerName('INTEGRATIONS_CONSUMER_NAME'),
    logger: log,
    // Safe to repeat: docs/redis-streams-migration.md section 4. A chat line is not tried again, so
    // one that a moderator removed in the meantime is never sent.
    onEvent: async (event: StreamEvent, parts) => {
      if (event.type !== 'chat.message' && event.type !== 'chat.command') {
        await parts.safe('mirror', () => queue(() => mirror.add(event)));
      } else if (parts.late) {
        if (mirrorTarget(discord())) countLateLine();
      } else {
        await queue(() => mirror.add(event)).catch((err) =>
          log.error('chat line not mirrored', { eventId: event.id, error: err }),
        );
      }
      await parts.safe('go-live', () =>
        golive(() => handleStreamEvent(db, event, new Date(), parts.late)),
      );
    },
    ...reader,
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
