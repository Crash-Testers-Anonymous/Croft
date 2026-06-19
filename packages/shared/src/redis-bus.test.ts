import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  COMMANDS_CHANNEL,
  consumeEventsGroup,
  EVENTS_DLQ_STREAM,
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
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn().mockResolvedValue(null),
    xack: vi.fn().mockResolvedValue(1),
    xpending: vi.fn().mockResolvedValue([]),
    xclaim: vi.fn().mockResolvedValue([]),
    xrange: vi.fn().mockResolvedValue([]),
  });
}

function fakeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function streamEntryFields(event: StreamEvent): string[] {
  return ['data', JSON.stringify(event)];
}

const sampleEvent: StreamEvent = {
  id: 'evt-1',
  timestamp: 'now',
  platform: 'twitch',
  type: 'follow',
  source: { userId: '1', username: 'a', displayName: 'A' },
  data: {},
};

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

describe('consumeEventsGroup', () => {
  it('creates the consumer group (tolerating BUSYGROUP) and acks an entry once onEvent resolves', async () => {
    const redis = fakeRedis();
    redis.xgroup.mockRejectedValueOnce(new Error('BUSYGROUP Consumer Group name already exists'));
    const onEvent = vi.fn().mockResolvedValue(undefined);
    // Mutable box, not a reassigned `let` — read inside the xreadgroup mock closure below, which
    // is only ever INVOKED after consumeEventsGroup() has returned and set box.handle (the
    // closure runs on the loop's second iteration, scheduled on the microtask queue after this
    // test function's synchronous body finishes).
    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    redis.xreadgroup
      .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]])
      // Second call: stop the loop instead of blocking for real.
      .mockImplementation(async () => {
        box.handle?.stop();
        return null;
      });

    box.handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'core-consumers',
      consumerName: 'c1',
      onEvent,
      logger: fakeLogger(),
    });
    await box.handle.done;

    expect(redis.xgroup).toHaveBeenCalledWith(
      'CREATE',
      STREAM_EVENTS_STREAM,
      'core-consumers',
      '$',
      'MKSTREAM',
    );
    expect(onEvent).toHaveBeenCalledWith(sampleEvent);
    expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'core-consumers', '1-0');
  });

  it('rejects a non-BUSYGROUP XGROUP CREATE error', async () => {
    const redis = fakeRedis();
    redis.xgroup.mockRejectedValueOnce(new Error('WRONGTYPE something else entirely'));
    const handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c1',
      onEvent: vi.fn(),
      logger: fakeLogger(),
    });

    await expect(handle.done).rejects.toThrow('WRONGTYPE');
  });

  it('does not XACK when onEvent rejects and the entry is still under the delivery-count threshold', async () => {
    const redis = fakeRedis();
    const onEvent = vi.fn().mockRejectedValue(new Error('downstream boom'));
    // deliveryCountFor's single-entry XPENDING lookup — 2 is under the default maxDeliveries (5).
    redis.xpending.mockResolvedValueOnce([['1-0', 'c1', 100, 2]]);
    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    redis.xreadgroup
      .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]])
      .mockImplementation(async () => {
        box.handle?.stop();
        return null;
      });

    box.handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c1',
      onEvent,
      logger: fakeLogger(),
    });
    await box.handle.done;

    expect(onEvent).toHaveBeenCalledWith(sampleEvent);
    expect(redis.xack).not.toHaveBeenCalled();
    expect(redis.xadd).not.toHaveBeenCalled(); // not dead-lettered yet
  });

  it('dead-letters an entry immediately once its delivery count reaches maxDeliveries', async () => {
    const redis = fakeRedis();
    const onEvent = vi.fn().mockRejectedValue(new Error('poison event'));
    // Delivery count already at the default threshold (5) — dead-letter on this very failure
    // rather than waiting for a later periodic reclaim pass.
    redis.xpending.mockResolvedValueOnce([['1-0', 'c1', 100, 5]]);
    redis.xrange.mockResolvedValueOnce([['1-0', streamEntryFields(sampleEvent)]]);
    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    redis.xreadgroup
      .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]])
      .mockImplementation(async () => {
        box.handle?.stop();
        return null;
      });

    box.handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c1',
      onEvent,
      logger: fakeLogger(),
    });
    await box.handle.done;

    expect(redis.xadd).toHaveBeenCalledTimes(1);
    const [stream, , ...fields] = redis.xadd.mock.calls[0];
    expect(stream).toBe(EVENTS_DLQ_STREAM);
    expect(fields).toEqual(
      expect.arrayContaining([
        'originalId',
        '1-0',
        'deliveryCount',
        '5',
        'lastError',
        'poison event',
      ]),
    );
    // Dead-lettering ACKs the original entry so it stops blocking the consumer group.
    expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'g', '1-0');
  });

  it('reclaimStale (periodic pass): dead-letters entries over threshold and XCLAIMs the rest', async () => {
    const redis = fakeRedis();
    const onEvent = vi.fn().mockResolvedValue(undefined);
    // First XPENDING call is the periodic reclaim pass's own — one entry over threshold (dead),
    // one under (reclaimable).
    redis.xpending.mockResolvedValueOnce([
      ['dead-1', 'other-consumer', 60_000, 6],
      ['ok-1', 'other-consumer', 60_000, 1],
    ]);
    redis.xrange.mockResolvedValueOnce([['dead-1', streamEntryFields(sampleEvent)]]);
    redis.xclaim.mockResolvedValueOnce([['ok-1', streamEntryFields(sampleEvent)]]);

    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    let readCalls = 0;
    redis.xreadgroup.mockImplementation(async () => {
      readCalls++;
      if (readCalls > 1) box.handle?.stop();
      return null; // no freshly-delivered entries — every entry here comes via reclaim
    });

    box.handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c1',
      onEvent,
      logger: fakeLogger(),
      claimIntervalMs: 0, // run the reclaim pass on every loop iteration for this test
    });
    await box.handle.done;

    expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'g', 'dead-1'); // dead-lettered
    expect(redis.xclaim).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'g', 'c1', 30_000, 'ok-1');
    expect(onEvent).toHaveBeenCalledWith(sampleEvent); // the reclaimed entry got processed
    expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'g', 'ok-1'); // and acked on success
  });
});
