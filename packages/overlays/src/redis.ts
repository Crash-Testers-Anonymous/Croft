import { Redis } from 'ioredis';

export {
  COMMANDS_CHANNEL,
  type ConsumeEventsGroupHandle,
  consumeEventsGroup,
  type OutboundCommand,
  resolveEventsConsumerName,
  type StreamEvent,
  subscribeToCommands,
  TTS_QUEUE_CHANNEL,
} from '@streamtool/shared';

// overlays never publishes to STREAM_EVENTS_CHANNEL/COMMANDS_CHANNEL (it only consumes both), so
// its two Redis connections are named/shaped differently from the shared createRedisClients'
// {publisher, subscriber} pair — kept local rather than moved to @streamtool/shared, which only
// owns the five functions every service uses identically.
//
// `eventsConsumerRedis` is a plain (non-pub/sub) connection, not a `subscribe`d one: it's used
// for `consumeEventsGroup`'s XREADGROUP loop (see index.ts), which occupies whichever connection
// it's issued on for up to that loop's own `blockMs` at a time — the same reason core's own
// events consumer-group connection (packages/core/src/index.ts's eventsConsumerRedis) can't be
// the pub/sub `subscriber` used for `subscribeToCommands` below.
export function createRedisClients(url = process.env.REDIS_URL) {
  if (!url) throw new Error('REDIS_URL is not set.');
  const eventsConsumerRedis = new Redis(url);
  const commandsSubscriber = new Redis(url);
  // For /ready's PING only. It cannot share eventsConsumerRedis: a PING queued behind an
  // XREADGROUP BLOCK waits up to blockMs (5 s), past the readiness check's 3 s timeout, so the
  // pod never went ready. Nor commandsSubscriber, which is in pub/sub mode.
  const healthRedis = new Redis(url);
  return { eventsConsumerRedis, commandsSubscriber, healthRedis };
}
