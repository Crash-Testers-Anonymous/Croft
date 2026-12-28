import { EventEmitter } from 'node:events';
import os from 'node:os';
import { context, createContextKey, propagation, ROOT_CONTEXT } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMMANDS_CHANNEL,
  consumeEventsGroup,
  EVENTS_DLQ_MAXLEN,
  EVENTS_DLQ_STREAM,
  EVENTS_STREAM_MAXLEN,
  publishCommand,
  publishEvent,
  reapStaleConsumers,
  resolveEventsConsumerName,
  STREAM_EVENTS_STREAM,
  subscribeToCommands,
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
    // consumeEventsGroup's startup + periodic stale-consumer reap (reapStaleConsumers) — default
    // to "no consumers registered" so existing tests in this file that don't care about reaping
    // see a stable no-op rather than an unmocked-method throw.
    xinfo: vi.fn().mockResolvedValue([]),
    xreadgroup: vi.fn().mockResolvedValue(null),
    xack: vi.fn().mockResolvedValue(1),
    xpending: vi.fn().mockResolvedValue([]),
    xclaim: vi.fn().mockResolvedValue([]),
    xrange: vi.fn().mockResolvedValue([]),
    // publishEvent's first-time-chatter stamp (see first-time-chatters.ts) — default to "always
    // first" (sadd returns 1) so existing tests in this file that don't care about the flag see
    // a stable, truthy default rather than an undefined mock return value.
    sadd: vi.fn().mockResolvedValue(1),
    del: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    // consumeEventsGroup's per-(group, event) dedup marker (claimFirstDelivery) — default to
    // "always a first delivery" ('OK', not null) so existing tests in this file that don't care
    // about dedup see every dispatched entry actually reach onEvent, same as before C8.
    set: vi.fn().mockResolvedValue('OK'),
    // The marker as another delivery left it; none by default.
    get: vi.fn().mockResolvedValue(null),
    // Replacing a marker that is still the one read.
    eval: vi.fn().mockResolvedValue(1),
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
  it('XADDs a stamped id/timestamp to the events stream, with approximate MAXLEN trimming', async () => {
    const redis = fakeRedis();
    const draft: Omit<StreamEvent, 'id' | 'timestamp'> = {
      platform: 'twitch',
      type: 'follow',
      source: { userId: '1', username: 'a', displayName: 'A' },
      data: {},
    };

    await publishEvent(redis as never, draft);

    expect(redis.xadd).toHaveBeenCalledTimes(1);
    const [stream, ...rest] = redis.xadd.mock.calls[0];
    expect(stream).toBe(STREAM_EVENTS_STREAM);
    expect(rest).toEqual(['MAXLEN', '~', EVENTS_STREAM_MAXLEN, '*', 'data', expect.any(String)]);

    const [, , , , , , dataField] = redis.xadd.mock.calls[0];
    const parsed = JSON.parse(dataField as string);
    expect(parsed).toMatchObject(draft);
    expect(typeof parsed.id).toBe('string');
    expect(typeof parsed.timestamp).toBe('string');
  });

  it('does not PUBLISH — Streams consumer groups are the only event transport (Phase 3)', async () => {
    const redis = fakeRedis();
    await publishEvent(redis as never, {
      platform: 'youtube',
      type: 'superchat',
      source: { userId: '3', username: 'c', displayName: 'C' },
      data: { amount: 5 },
    });

    expect(redis.publish).not.toHaveBeenCalled();
  });

  it('stamps chat.message events with data.isFirstTimeChatter via SADD against the shared key', async () => {
    const redis = fakeRedis();
    redis.sadd.mockResolvedValueOnce(1); // newly added — first time

    await publishEvent(redis as never, {
      platform: 'twitch',
      type: 'chat.message',
      source: { userId: 'u1', username: 'a', displayName: 'A' },
      data: {},
    });

    expect(redis.sadd).toHaveBeenCalledWith('streamtool:seen-chatters', 'twitch:u1');
    const [, , , , , , dataField] = redis.xadd.mock.calls[0];
    const parsed = JSON.parse(dataField as string);
    expect(parsed.data.isFirstTimeChatter).toBe(true);
  });

  it('stamps chat.command events with data.isFirstTimeChatter=false for an already-seen chatter', async () => {
    const redis = fakeRedis();
    redis.sadd.mockResolvedValueOnce(0); // already a member — not first time

    await publishEvent(redis as never, {
      platform: 'tiktok',
      type: 'chat.command',
      source: { userId: 'u2', username: 'b', displayName: 'B' },
      data: { command: 'help', args: [] },
    });

    const [, , , , , , dataField] = redis.xadd.mock.calls[0];
    const parsed = JSON.parse(dataField as string);
    expect(parsed.data.isFirstTimeChatter).toBe(false);
    expect(parsed.data.command).toBe('help'); // existing data fields untouched
  });

  it('does not touch SADD or add isFirstTimeChatter for a non-chat event type', async () => {
    const redis = fakeRedis();

    await publishEvent(redis as never, {
      platform: 'twitch',
      type: 'follow',
      source: { userId: 'u3', username: 'c', displayName: 'C' },
      data: {},
    });

    expect(redis.sadd).not.toHaveBeenCalled();
    const [, , , , , , dataField] = redis.xadd.mock.calls[0];
    const parsed = JSON.parse(dataField as string);
    expect(parsed.data).not.toHaveProperty('isFirstTimeChatter');
  });
});

describe('M8: traceparent propagation across the Redis hop', () => {
  // A minimal hand-rolled TextMapPropagator, not @opentelemetry/core's real W3CTraceContextPropagator
  // — this only needs to prove publishEvent/consumeEventsGroup correctly call inject/extract and
  // thread the resulting Context through, not re-verify W3C's own wire format (that's
  // @opentelemetry/core's test suite's job). Round-trips an arbitrary marker value through a
  // Context so the assertions below can check "did the value survive the Redis hop" directly.
  const MARKER_KEY = createContextKey('redis-bus.test marker');
  class FakePropagator {
    inject(ctx: import('@opentelemetry/api').Context, carrier: Record<string, string>) {
      const marker = ctx.getValue(MARKER_KEY);
      if (marker) carrier.traceparent = String(marker);
    }
    extract(ctx: import('@opentelemetry/api').Context, carrier: Record<string, string>) {
      return carrier.traceparent ? ctx.setValue(MARKER_KEY, carrier.traceparent) : ctx;
    }
    fields() {
      return ['traceparent'];
    }
  }

  // context.with()/context.active() are no-ops with @opentelemetry/api's default context manager
  // (proven by hand against this exact scenario before writing this test — with no manager
  // registered, `context.active()` inside a `context.with(ctx, fn)` callback returns ROOT_CONTEXT,
  // not `ctx`) — which is correct behavior for "OTel disabled", but means these tests need a real
  // AsyncLocalStorage-backed manager registered to exercise the code path that actually runs once
  // an operator turns OTEL_ENABLED on (NodeSDK.start() registers one as part of enabling tracing;
  // see otel.ts). Registering only for this describe block, disabled after each test, so it
  // doesn't leak into the plain publishEvent/consumeEventsGroup tests above (which deliberately
  // exercise the no-manager-registered default).
  afterEach(() => {
    propagation.disable();
    context.disable();
  });

  it('publishEvent injects a traceparent field when a propagator + active context carry one', async () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new FakePropagator());
    const redis = fakeRedis();
    const activeCtx = ROOT_CONTEXT.setValue(MARKER_KEY, 'fake-traceparent-abc');

    await context.with(activeCtx, () =>
      publishEvent(redis as never, {
        platform: 'twitch',
        type: 'follow',
        source: { userId: '1', username: 'a', displayName: 'A' },
        data: {},
      }),
    );

    const fields = redis.xadd.mock.calls[0].slice(1); // drop the stream-name arg
    const tpIdx = fields.indexOf('traceparent');
    expect(tpIdx).toBeGreaterThan(-1);
    expect(fields[tpIdx + 1]).toBe('fake-traceparent-abc');
  });

  it('publishEvent adds no traceparent field with the default no-op propagator (OTel disabled)', async () => {
    const redis = fakeRedis();
    await publishEvent(redis as never, {
      platform: 'twitch',
      type: 'follow',
      source: { userId: '1', username: 'a', displayName: 'A' },
      data: {},
    });

    expect(redis.xadd.mock.calls[0]).not.toContain('traceparent');
  });

  it("consumeEventsGroup's onEvent runs inside the context extracted from the entry's traceparent field", async () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new FakePropagator());
    const redis = fakeRedis();
    let observedMarker: unknown;
    const onEvent = vi.fn().mockImplementation(async () => {
      observedMarker = context.active().getValue(MARKER_KEY);
    });
    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    const fieldsWithTraceparent = [
      ...streamEntryFields(sampleEvent),
      'traceparent',
      'fake-traceparent-xyz',
    ];
    redis.xreadgroup
      .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', fieldsWithTraceparent]]]])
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

    expect(observedMarker).toBe('fake-traceparent-xyz');
  });

  it('consumeEventsGroup falls back to ROOT_CONTEXT when the entry has no traceparent field', async () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new FakePropagator());
    const redis = fakeRedis();
    let observedMarker: unknown = 'not-yet-set';
    const onEvent = vi.fn().mockImplementation(async () => {
      observedMarker = context.active().getValue(MARKER_KEY);
    });
    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    redis.xreadgroup
      .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]])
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

    expect(observedMarker).toBeUndefined();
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
    expect(onEvent).toHaveBeenCalledWith(sampleEvent, expect.anything());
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

    expect(onEvent).toHaveBeenCalledWith(sampleEvent, expect.anything());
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
    const [stream, , , maxlen, , ...fields] = redis.xadd.mock.calls[0];
    expect(stream).toBe(EVENTS_DLQ_STREAM);
    // The DLQ is MAXLEN-trimmed the same way the main stream is (C3) — was previously unbounded.
    expect(maxlen).toBe(EVENTS_DLQ_MAXLEN);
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
    expect(onEvent).toHaveBeenCalledWith(sampleEvent, expect.anything()); // the reclaimed entry got processed
    expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'g', 'ok-1'); // and acked on success
  });

  it('backpressure: pauses XREADGROUP once maxInFlight is reached, resumes once it drains', async () => {
    const redis = fakeRedis();
    // onEvent never resolves on its own — held open by `release()` below, so the dispatched
    // entry stays in `inFlight` until the test explicitly lets it go.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onEvent = vi.fn().mockImplementation(() => held);

    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    let readCalls = 0;
    redis.xreadgroup.mockImplementation(async () => {
      readCalls++;
      if (readCalls === 1) {
        // One entry delivered, filling the (maxInFlight: 1) ceiling immediately.
        return [[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]];
      }
      // Any read after the first would mean backpressure failed to pause the loop.
      box.handle?.stop();
      return null;
    });

    box.handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c1',
      onEvent,
      logger: fakeLogger(),
      maxInFlight: 1,
      backpressurePollMs: 1,
    });

    // Give the loop time to run the startup reap pass, read the one entry, hit the ceiling, and
    // start polling — during which it must NOT issue a second XREADGROUP. A real (short) delay
    // rather than a fixed microtask-tick count, since the startup reap adds its own await chain
    // (XGROUP CREATE, then XINFO CONSUMERS) ahead of the first XREADGROUP.
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readCalls).toBe(1);
    expect(onEvent).toHaveBeenCalledTimes(1);

    // Draining the one in-flight entry should let the loop resume — it then reads once more
    // (returning null) and stops, per the mock above.
    release();
    await box.handle.done;
    expect(readCalls).toBe(2);
  });

  it('runs a stale-consumer reap pass at startup, before the first XREADGROUP', async () => {
    const redis = fakeRedis();
    redis.xinfo.mockResolvedValueOnce([
      ['name', 'dead-consumer', 'pending', 0, 'idle', 999_999_999, 'inactive', 999_999_999],
    ]);
    const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
    redis.xreadgroup.mockImplementation(async () => {
      box.handle?.stop();
      return null;
    });

    box.handle = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c1',
      onEvent: vi.fn(),
      logger: fakeLogger(),
    });
    await box.handle.done;

    expect(redis.xinfo).toHaveBeenCalledWith('CONSUMERS', STREAM_EVENTS_STREAM, 'g');
    expect(redis.xgroup).toHaveBeenCalledWith(
      'DELCONSUMER',
      STREAM_EVENTS_STREAM,
      'g',
      'dead-consumer',
    );
  });

  describe('C8: per-(group, event) redelivery dedup', () => {
    it('skips onEvent and acks immediately on a redelivery of an already-processed event', async () => {
      const redis = fakeRedis();
      redis.set.mockResolvedValueOnce('OK'); // first delivery — fresh
      redis.set.mockResolvedValueOnce(null); // redelivery — SET NX fails, already seen
      redis.get.mockResolvedValueOnce(JSON.stringify({ entry: '1-0' }));
      const onEvent = vi.fn().mockResolvedValue(undefined);
      const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
      redis.xreadgroup
        .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]])
        // Same entry delivered again (e.g. a reclaim after a slow ack) — same event.id.
        .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-1', streamEntryFields(sampleEvent)]]]])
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

      expect(onEvent).toHaveBeenCalledTimes(1); // NOT called for the redelivered entry
      expect(redis.set).toHaveBeenNthCalledWith(
        1,
        `streamtool:events:seen:core-consumers:${sampleEvent.id}`,
        expect.stringContaining('"entry":"1-0"'),
        'EX',
        3600,
        'NX',
      );
      // Both stream entries get acked — the redelivered one is acked immediately without
      // reaching onEvent, not left pending forever.
      expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'core-consumers', '1-0');
      expect(redis.xack).toHaveBeenCalledWith(STREAM_EVENTS_STREAM, 'core-consumers', '1-1');
    });

    it('scopes the dedup key by groupName, so two different consumer groups both process the same event', async () => {
      const redis = fakeRedis(); // 'OK' (fresh) for every call — a real Redis would too, since
      // the two groups' keys differ by groupName and neither has claimed the other's key.
      const onEvent = vi.fn().mockResolvedValue(undefined);
      const box: { handle?: ReturnType<typeof consumeEventsGroup> } = {};
      redis.xreadgroup
        .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]])
        .mockImplementation(async () => {
          box.handle?.stop();
          return null;
        });

      box.handle = consumeEventsGroup({
        redis: redis as never,
        groupName: 'ai-consumers',
        consumerName: 'c1',
        onEvent,
        logger: fakeLogger(),
      });
      await box.handle.done;

      expect(onEvent).toHaveBeenCalledTimes(1);
      expect(redis.set).toHaveBeenCalledWith(
        `streamtool:events:seen:ai-consumers:${sampleEvent.id}`,
        expect.stringContaining('"entry":"1-0"'),
        'EX',
        3600,
        'NX',
      );
    });

    it('skips the dedup check entirely when dedupTtlSeconds is 0', async () => {
      const redis = fakeRedis();
      redis.set.mockResolvedValue(null); // would look like "already seen" if dedup ran
      const onEvent = vi.fn().mockResolvedValue(undefined);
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
        dedupTtlSeconds: 0,
      });
      await box.handle.done;

      expect(onEvent).toHaveBeenCalledTimes(1);
      expect(redis.set).not.toHaveBeenCalled();
    });
  });
});

describe('resolveEventsConsumerName', () => {
  const ENV_VAR = 'TEST_EVENTS_CONSUMER_NAME';
  afterEach(() => {
    delete process.env[ENV_VAR];
  });

  it('uses the env var override when set', () => {
    process.env[ENV_VAR] = 'my-stable-name';
    expect(resolveEventsConsumerName(ENV_VAR)).toBe('my-stable-name');
  });

  it('falls back to os.hostname() when the env var is unset or empty', () => {
    delete process.env[ENV_VAR];
    expect(resolveEventsConsumerName(ENV_VAR)).toBe(os.hostname());
    process.env[ENV_VAR] = '';
    expect(resolveEventsConsumerName(ENV_VAR)).toBe(os.hostname());
  });
});

describe('reapStaleConsumers', () => {
  function xinfoRow(name: string, pending: number, idleMs: number) {
    return ['name', name, 'pending', pending, 'idle', idleMs, 'inactive', idleMs];
  }

  it('DELCONSUMERs only consumers that are both idle past staleMs AND have zero pending entries', async () => {
    const redis = fakeRedis();
    redis.xinfo.mockResolvedValueOnce([
      xinfoRow('stale-idle', 0, 25 * 60 * 60 * 1000), // past 24h default, no pending — reap
      xinfoRow('recent', 0, 60_000), // idle but well under the default threshold — keep
      xinfoRow('stale-but-busy', 5, 25 * 60 * 60 * 1000), // past threshold but still has pending — keep
    ]);

    const reaped = await reapStaleConsumers({ redis: redis as never, groupName: 'g' });

    expect(reaped).toBe(1);
    expect(redis.xgroup).toHaveBeenCalledTimes(1);
    expect(redis.xgroup).toHaveBeenCalledWith(
      'DELCONSUMER',
      STREAM_EVENTS_STREAM,
      'g',
      'stale-idle',
    );
  });

  it('respects a custom staleMs threshold', async () => {
    const redis = fakeRedis();
    redis.xinfo.mockResolvedValueOnce([xinfoRow('c1', 0, 5_000)]);

    await expect(
      reapStaleConsumers({ redis: redis as never, groupName: 'g', staleMs: 10_000 }),
    ).resolves.toBe(0);
    expect(redis.xgroup).not.toHaveBeenCalled();

    redis.xinfo.mockResolvedValueOnce([xinfoRow('c1', 0, 5_000)]);
    await expect(
      reapStaleConsumers({ redis: redis as never, groupName: 'g', staleMs: 1_000 }),
    ).resolves.toBe(1);
  });

  it('returns 0 and does not throw when XINFO CONSUMERS fails', async () => {
    const redis = fakeRedis();
    redis.xinfo.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      reapStaleConsumers({ redis: redis as never, groupName: 'g', logger: fakeLogger() }),
    ).resolves.toBe(0);
    expect(redis.xgroup).not.toHaveBeenCalled();
  });

  it('returns 0 against an empty/no-consumers reply', async () => {
    const redis = fakeRedis();
    redis.xinfo.mockResolvedValueOnce([]);
    await expect(reapStaleConsumers({ redis: redis as never, groupName: 'g' })).resolves.toBe(0);
  });
});

describe('consumeEventsGroup when an XACK fails', () => {
  const entry = [[STREAM_EVENTS_STREAM, [['1-0', streamEntryFields(sampleEvent)]]]];

  /** Delivers one entry, then nothing, yielding between reads like a blocking XREADGROUP. */
  function redisWithOneEntry() {
    const redis = fakeRedis();
    let delivered = false;
    redis.xreadgroup.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      if (delivered) return null;
      delivered = true;
      return entry;
    });
    return redis;
  }

  function start(redis: ReturnType<typeof fakeRedis>, extra: object = {}) {
    const onEvent = vi.fn(async () => {});
    const logger = fakeLogger();
    const group = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c',
      onEvent,
      logger,
      blockMs: 2,
      ackRetryMs: 5,
      ...extra,
    });
    return { group, onEvent, logger };
  }

  const closed = new Error('Connection is closed.');

  it('logs it and acks on a later pass', async () => {
    const redis = redisWithOneEntry();
    redis.xack.mockRejectedValueOnce(closed);
    const { group, logger } = start(redis);

    await vi.waitFor(() => expect(redis.xack).toHaveBeenCalledTimes(2));
    group.stop();
    await expect(group.done).resolves.toBeUndefined();
    expect(redis.xack).toHaveBeenLastCalledWith(STREAM_EVENTS_STREAM, 'g', '1-0');
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('XACK'), expect.anything());
  });

  it('does the same for an already-seen event and for an unreadable entry', async () => {
    for (const fields of [streamEntryFields(sampleEvent), ['data', 'not json'], ['other', 'x']]) {
      const redis = fakeRedis();
      redis.set.mockResolvedValue(null);
      redis.get.mockResolvedValue(JSON.stringify({ entry: '0-1' }));
      redis.xreadgroup.mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [['1-0', fields]]]]);
      redis.xreadgroup.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(null), 2)),
      );
      redis.xack.mockRejectedValueOnce(closed);
      const { group, onEvent } = start(redis);

      await vi.waitFor(() => expect(redis.xack).toHaveBeenCalledTimes(2));
      group.stop();
      await group.done;
      expect(onEvent).not.toHaveBeenCalled();
    }
  });

  it('tries and logs a failing ack once per pause, not once per read or event', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); // stands still, except where the test moves it
    const redis = fakeRedis();
    const box: { stop?: () => void } = {};
    const logged: number[] = [];
    let n = 0;
    redis.xreadgroup.mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      n++;
      if (n % 20 === 0) {
        logged.push(logger.error.mock.calls.length);
        vi.setSystemTime(Date.now() + 100);
      }
      if (n === 60) {
        redis.xack.mockResolvedValue(1);
        box.stop?.();
      }
      const event = { ...sampleEvent, id: `evt-${n}` };
      return [[STREAM_EVENTS_STREAM, [[`${n}-0`, streamEntryFields(event)]]]];
    });
    redis.xack.mockRejectedValue(closed);
    const { group, onEvent, logger } = start(redis, { ackRetryMs: 100 });
    box.stop = group.stop;
    await group.done;
    vi.useRealTimers();
    expect(logged).toEqual([1, 2, 3]); // twenty events and reads in each pause
    expect(onEvent).toHaveBeenCalledTimes(60);
    // Nothing is lost by waiting: every handled entry is acked in the end.
    const acked = new Set(redis.xack.mock.calls.flatMap((call: unknown[]) => call.slice(2)));
    expect(acked.size).toBe(60);
  });

  it('neither redelivers nor dead-letters a handled entry whose ack is still owed', async () => {
    const redis = redisWithOneEntry();
    redis.xack.mockRejectedValue(closed);
    // Stale once it has been handled and the ack has failed.
    redis.xpending.mockImplementation(async () =>
      redis.xack.mock.calls.length > 0 ? [['1-0', 'c', 60_000, 9]] : [],
    );
    const { group, onEvent } = start(redis, { claimIntervalMs: 1 });

    await vi.waitFor(() => expect(redis.xpending.mock.calls.length).toBeGreaterThan(3));
    group.stop();
    await group.done;
    expect(redis.xclaim).not.toHaveBeenCalled();
    expect(redis.xadd).not.toHaveBeenCalled();
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('writes one dead-letter copy when the ack after it fails', async () => {
    const redis = fakeRedis();
    redis.xreadgroup.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(null), 2)),
    );
    redis.xpending.mockResolvedValue([['1-0', 'dead', 60_000, 9]]);
    redis.xack.mockRejectedValue(closed);
    const { group } = start(redis, { claimIntervalMs: 1 });

    await vi.waitFor(() => expect(redis.xpending.mock.calls.length).toBeGreaterThan(3));
    group.stop();
    await group.done;
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });

  it('tries once more on stop, after the running work has finished', async () => {
    const redis = redisWithOneEntry();
    redis.xack.mockRejectedValueOnce(closed);
    let finish = () => {};
    const { group } = start(redis, {
      blockMs: 2,
      onEvent: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    const done = vi.fn();
    void group.done.then(done);

    await vi.waitFor(() => expect(redis.set).toHaveBeenCalled());
    group.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).not.toHaveBeenCalled();
    finish();
    await group.done;
    expect(redis.xack).toHaveBeenCalledTimes(2);
  });
});

describe('consumeEventsGroup markers', () => {
  /** One entry, delivered as new or through a reclaim pass. */
  function start(
    redis: ReturnType<typeof fakeRedis>,
    how: 'new' | 'reclaimed',
    onEvent = vi.fn(async () => {}),
  ) {
    const idle = () => new Promise((resolve) => setTimeout(() => resolve(null), 2));
    const entries = [['1-0', streamEntryFields(sampleEvent)]];
    if (how === 'new') redis.xreadgroup.mockResolvedValueOnce([[STREAM_EVENTS_STREAM, entries]]);
    else {
      redis.xpending.mockResolvedValueOnce([['1-0', 'gone', 60_000, 1]]);
      redis.xclaim.mockResolvedValueOnce(entries);
    }
    redis.xreadgroup.mockImplementation(idle);
    const logger = fakeLogger();
    const group = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c',
      onEvent,
      logger,
      blockMs: 2,
      claimIntervalMs: how === 'new' ? 60_000 : 0,
    });
    const stop = () => {
      group.stop();
      return group.done;
    };
    return { onEvent, logger, stop };
  }

  it('makes no extra Redis call for an ordinary event: one SET NX and one XACK', async () => {
    const redis = fakeRedis();
    const { stop } = start(redis, 'new');
    await vi.waitFor(() => expect(redis.xack).toHaveBeenCalled());
    await stop();
    expect(redis.set).toHaveBeenCalledTimes(1);
    expect(redis.xack).toHaveBeenCalledTimes(1);
    for (const other of [redis.get, redis.xpending, redis.xclaim, redis.xadd, redis.del]) {
      expect(other).not.toHaveBeenCalled();
    }
  });

  it('handles a new entry whose SET NX was sent twice by the client', async () => {
    const redis = fakeRedis();
    redis.set.mockResolvedValueOnce(null);
    redis.get.mockImplementation(async () => redis.set.mock.calls[0][1]); // what we wrote ourselves
    const { onEvent, stop } = start(redis, 'new');
    await vi.waitFor(() => expect(redis.xack).toHaveBeenCalled());
    await stop();
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('does not start without its marker, and starts normally on the next pass', async () => {
    const redis = fakeRedis();
    const id = `${Date.now()}-0`; // an old id could have had a marker that has expired
    redis.set.mockRejectedValueOnce(new Error('redis down'));
    redis.xreadgroup
      .mockResolvedValueOnce([[STREAM_EVENTS_STREAM, [[id, streamEntryFields(sampleEvent)]]]])
      .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(null), 2)));
    // Idle from the start: the pass after the failure takes it.
    redis.xpending.mockImplementation(async () =>
      redis.xack.mock.calls.length ? [] : [[id, 'c', 60_000, 1]],
    );
    redis.xclaim.mockImplementation(async () => [[id, streamEntryFields(sampleEvent)]]);
    const post = vi.fn(async () => {});
    const seen: boolean[] = [];
    const group = consumeEventsGroup({
      redis: redis as never,
      groupName: 'g',
      consumerName: 'c',
      onEvent: async (_event, parts) => {
        seen.push(parts.redelivered);
        await parts.once('post', post);
      },
      logger: fakeLogger(),
      blockMs: 2,
      claimIntervalMs: 20,
    });
    await vi.waitFor(() => expect(redis.xack).toHaveBeenCalled());
    group.stop();
    await group.done;
    expect(post).toHaveBeenCalledTimes(1);
    const [claimed] = redis.xclaim.mock.invocationCallOrder;
    expect(post.mock.invocationCallOrder[0]).toBeGreaterThan(claimed as number);
    expect(seen).toEqual([false]); // nobody had started it
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('takes an entry without a marker as cut off from half a marker life on', async () => {
    for (const [minutes, runs] of [
      [20, 1],
      [40, 0],
    ]) {
      const id = `${Date.now() - (minutes as number) * 60_000}-0`;
      const redis = fakeRedis();
      redis.xpending.mockResolvedValueOnce([[id, 'gone', 60_000, 1]]);
      redis.xclaim.mockResolvedValueOnce([[id, streamEntryFields(sampleEvent)]]);
      redis.xreadgroup.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(null), 2)),
      );
      const post = vi.fn(async () => {});
      const group = consumeEventsGroup({
        redis: redis as never,
        groupName: 'g',
        consumerName: 'c',
        onEvent: async (_event, parts) => void (await parts.once('post', post)),
        logger: fakeLogger(),
        blockMs: 2,
        claimIntervalMs: 0,
      });
      await vi.waitFor(() => expect(redis.xack).toHaveBeenCalled());
      group.stop();
      await group.done;
      expect(post).toHaveBeenCalledTimes(runs as number);
    }
  });

  it('runs nothing while the marker of a redelivered entry cannot be read or written', async () => {
    for (const command of ['get', 'eval'] as const) {
      const redis = fakeRedis();
      redis[command].mockRejectedValue(new Error('redis down'));
      const { onEvent, logger, stop } = start(redis, 'reclaimed');
      await vi.waitFor(() =>
        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining('marker not available'),
          expect.anything(),
        ),
      );
      await stop();
      expect(onEvent).not.toHaveBeenCalled();
      expect(redis.xack).not.toHaveBeenCalled();
    }
  });
});
