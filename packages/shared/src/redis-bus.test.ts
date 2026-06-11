import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  COMMANDS_CHANNEL,
  publishCommand,
  publishEvent,
  STREAM_EVENTS_CHANNEL,
  subscribeToCommands,
  subscribeToEvents,
} from './redis-bus.js';
import type { OutboundCommand, StreamEvent } from './types.js';

/** Minimal ioredis stand-in — a real EventEmitter (for the `subscriber.on('message', ...)`
 * path) plus spies for the handful of commands this module calls. Matches the pattern used by
 * packages/integrations/src/webhook-dedupe.test.ts's fakeRedis. */
function fakeRedis() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    publish: vi.fn().mockResolvedValue(1),
    subscribe: vi.fn((_channel: string, cb?: (err: Error | null) => void) => cb?.(null)),
  });
}

describe('publishEvent', () => {
  it('publishes to STREAM_EVENTS_CHANNEL with a stamped id/timestamp', async () => {
    const redis = fakeRedis();
    const draft: Omit<StreamEvent, 'id' | 'timestamp'> = {
      platform: 'twitch',
      type: 'follow',
      source: { userId: '1', username: 'a', displayName: 'A' },
      data: {},
    };

    await publishEvent(redis as never, draft);

    expect(redis.publish).toHaveBeenCalledTimes(1);
    const [channel, payload] = redis.publish.mock.calls[0];
    expect(channel).toBe(STREAM_EVENTS_CHANNEL);
    const parsed = JSON.parse(payload as string);
    expect(parsed).toMatchObject(draft);
    expect(typeof parsed.id).toBe('string');
    expect(typeof parsed.timestamp).toBe('string');
  });
});

describe('subscribeToEvents', () => {
  it('subscribes to STREAM_EVENTS_CHANNEL and forwards parsed events', () => {
    const redis = fakeRedis();
    const onEvent = vi.fn();
    subscribeToEvents(redis as never, onEvent);

    expect(redis.subscribe).toHaveBeenCalledWith(STREAM_EVENTS_CHANNEL, expect.any(Function));

    const event: StreamEvent = {
      id: 'x',
      timestamp: 'now',
      platform: 'twitch',
      type: 'follow',
      source: { userId: '1', username: 'a', displayName: 'A' },
      data: {},
    };
    redis.emit('message', STREAM_EVENTS_CHANNEL, JSON.stringify(event));

    expect(onEvent).toHaveBeenCalledWith(event);
  });

  it('ignores messages on other channels', () => {
    const redis = fakeRedis();
    const onEvent = vi.fn();
    subscribeToEvents(redis as never, onEvent);

    redis.emit('message', COMMANDS_CHANNEL, '{}');

    expect(onEvent).not.toHaveBeenCalled();
  });

  it('swallows malformed JSON rather than throwing inside the event handler', () => {
    const redis = fakeRedis();
    const onEvent = vi.fn();
    subscribeToEvents(redis as never, onEvent);

    expect(() => redis.emit('message', STREAM_EVENTS_CHANNEL, 'not json')).not.toThrow();
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe('publishCommand / subscribeToCommands', () => {
  it('publishes a command to COMMANDS_CHANNEL as-is (no id/timestamp stamping)', async () => {
    const redis = fakeRedis();
    const command: OutboundCommand = { target: 'tts', type: 'tts.speak', payload: { text: 'hi' } };

    await publishCommand(redis as never, command);

    expect(redis.publish).toHaveBeenCalledWith(COMMANDS_CHANNEL, JSON.stringify(command));
  });

  it('subscribes to COMMANDS_CHANNEL and forwards every command with no target filtering', () => {
    // Generic — each service's own commands.ts/index.ts filters to its own target, matching
    // twitch/tts/integrations' existing pattern (see docs/redis-streams-migration.md Phase 0).
    const redis = fakeRedis();
    const onCommand = vi.fn();
    subscribeToCommands(redis as never, onCommand);

    const command: OutboundCommand = { target: 'overlays', type: 'overlay.trigger', payload: {} };
    redis.emit('message', COMMANDS_CHANNEL, JSON.stringify(command));

    expect(onCommand).toHaveBeenCalledWith(command);
  });
});
