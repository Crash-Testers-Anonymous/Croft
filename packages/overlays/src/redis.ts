import { Redis } from 'ioredis';

export {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  type StreamEvent,
  subscribeToCommands,
  subscribeToEvents,
} from '@streamtool/shared';

// overlays never publishes to STREAM_EVENTS_CHANNEL/COMMANDS_CHANNEL (it only subscribes to
// both), so its two Redis connections are named/shaped differently from the shared
// createRedisClients' {publisher, subscriber} pair — kept local rather than moved to
// @streamtool/shared, which only owns the five functions every service uses identically.
export function createRedisClients(url = process.env.REDIS_URL) {
  if (!url) throw new Error('REDIS_URL is not set.');
  const eventsSubscriber = new Redis(url);
  const commandsSubscriber = new Redis(url);
  return { eventsSubscriber, commandsSubscriber };
}
