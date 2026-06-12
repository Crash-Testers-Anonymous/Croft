import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  COMMANDS_CHANNEL,
  EVENTS_STREAM_MAXLEN,
  publishCommand,
  publishEvent,
  STREAM_EVENTS_CHANNEL,
  STREAM_EVENTS_STREAM,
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
    xadd: vi.fn().mockResolvedValue('1-0'),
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

  it('also XADDs the same payload to the events stream, with approximate MAXLEN trimming', async () => {
    const redis = fakeRedis();
    const draft: Omit<StreamEvent, 'id' | 'timestamp'> = {
      platform: 'twitch',
      type: 'cheer',
      source: { userId: '2', username: 'b', displayName: 'B' },
      data: { bits: 100 },
    };

    await publishEvent(redis as never, draft);

    expect(redis.xadd).toHaveBeenCalledTimes(1);
    const [stream, ...rest] = redis.xadd.mock.calls[0];
    expect(stream).toBe(STREAM_EVENTS_STREAM);
    expect(rest).toEqual(['MAXLEN', '~', EVENTS_STREAM_MAXLEN, '*', 'data', expect.any(String)]);

    const [, , , , , , dataField] = redis.xadd.mock.calls[0];
    const parsed = JSON.parse(dataField as string);
    expect(parsed).toMatchObject(draft);
  });

  it('sends the identical JSON payload to both PUBLISH and XADD', async () => {
    const redis = fakeRedis();
    await publishEvent(redis as never, {
      platform: 'youtube',
      type: 'superchat',
      source: { userId: '3', username: 'c', displayName: 'C' },
      data: { amount: 5 },
    });

    const publishedPayload = redis.publish.mock.calls[0][1];
    const xaddPayload = redis.xadd.mock.calls[0][6];
    expect(xaddPayload).toBe(publishedPayload);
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
