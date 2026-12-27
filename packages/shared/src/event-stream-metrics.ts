/**
 * DLQ depth + consumer-group lag metrics for `streamtool:events:stream` — the operational
 * follow-up the review flagged: consumeEventsGroup gives every consumer real durability
 * (redelivery, dead-lettering, reclaim), but nothing surfaced any of that to an operator short of
 * running `redis-cli XINFO GROUPS`/`XLEN` by hand. These two observable gauges make "is a
 * consumer falling behind" and "are entries piling up in the dead-letter stream" visible through
 * the same OTel pipeline as every other metric in metrics.ts, at zero cost when OTEL_ENABLED is
 * unset (see that file's own doc comment for why the no-op-Meter trick makes that safe).
 *
 * Deliberately a standalone poller, not wired into consumeEventsGroup's own reclaim-pass interval
 * — DLQ depth and per-group lag are a property of the STREAM (queryable via a plain, non-group-
 * bound connection), not of any one consumer's read loop, so measuring them independently keeps
 * this decoupled from which (or how many) consumer groups happen to be running in this process.
 * A single core replica polling this is enough to cover the whole stream/DLQ, regardless of how
 * many services (core/overlays/ai/tts) are consuming it — but any service may start this poller;
 * nothing here assumes it's core-only.
 */

import { metrics } from '@opentelemetry/api';
import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';
import { EVENTS_DLQ_STREAM, STREAM_EVENTS_STREAM } from './redis-bus.js';

const meter = metrics.getMeter('@streamtool/shared');

const dlqDepthGauge = meter.createObservableGauge('streamtool_events_dlq_depth', {
  description:
    'Number of entries currently in the events dead-letter stream (streamtool:events:dlq) — nonzero and growing means some event type is failing every consumer retry attempt',
});
let currentDlqDepth = 0;
dlqDepthGauge.addCallback((observableResult) => {
  observableResult.observe(currentDlqDepth);
});

const RECENT_DLQ_MS = 10 * 60_000;
const dlqRecentGauge = meter.createObservableGauge('streamtool_events_dlq_recent', {
  description:
    'Entries added to the events dead-letter stream in the last 10 minutes (at most 1000)',
});
let currentDlqRecent = 0;
dlqRecentGauge.addCallback((observableResult) => {
  observableResult.observe(currentDlqRecent);
});

const consumerLagGauge = meter.createObservableGauge('streamtool_events_consumer_lag', {
  description:
    "Number of stream entries not yet delivered to a consumer group (XINFO GROUPS' own \"lag\" field) — nonzero and growing means that group's consumer(s) can't keep up with inbound events",
});
const consumerPendingGauge = meter.createObservableGauge('streamtool_events_consumer_pending', {
  description:
    'Number of entries delivered to a consumer group but not yet XACKed (in-flight or stuck) — sustained nonzero for one group specifically (not just briefly during normal processing) suggests a stuck/crashed consumer, worth cross-checking against claimIdleMs',
});

interface GroupMetrics {
  lag: number;
  pending: number;
}
let currentGroupMetrics = new Map<string, GroupMetrics>();

consumerLagGauge.addCallback((observableResult) => {
  for (const [group, m] of currentGroupMetrics) {
    observableResult.observe(m.lag, { group });
  }
});
consumerPendingGauge.addCallback((observableResult) => {
  for (const [group, m] of currentGroupMetrics) {
    observableResult.observe(m.pending, { group });
  }
});

/** XINFO GROUPS' reply shape: one flat [field, value, field, value, ...] array per group. Parsed
 * defensively (unknown group loses no other group's data) since this runs on every poll tick and
 * a single malformed reply shouldn't take down the whole poller. Exported (not just internal) so
 * this parsing logic — the one piece of real branching in this file — can be unit-tested
 * directly against the exact reply shapes ioredis returns, without needing a live Redis. */
export function parseGroupsReply(reply: unknown): Map<string, GroupMetrics> {
  const result = new Map<string, GroupMetrics>();
  if (!Array.isArray(reply)) return result;
  for (const group of reply) {
    if (!Array.isArray(group)) continue;
    const fields: Record<string, unknown> = {};
    for (let i = 0; i < group.length - 1; i += 2) {
      fields[String(group[i])] = group[i + 1];
    }
    const name = typeof fields.name === 'string' ? fields.name : undefined;
    if (!name) continue;
    // `lag` is only present on Redis 7+ (added alongside consumer-group lag tracking) — older
    // Redis (this project ships redis:7-alpine, but a self-hosted operator could point
    // REDIS_URL at something else) reports `null`/absent here. Fall back to 0 rather than NaN,
    // since a missing lag figure is "unknown," not "definitely zero" — but a metric that's
    // sometimes NaN is worse than one that's occasionally a hopeful zero.
    const lag = typeof fields.lag === 'number' ? fields.lag : 0;
    const pending = typeof fields.pending === 'number' ? fields.pending : 0;
    result.set(name, { lag, pending });
  }
  return result;
}

export interface EventStreamMetricsPollerOptions {
  /** Plain (non-blocking, non-subscriber) Redis connection — XLEN/XINFO are quick, non-blocking
   * commands, so unlike consumeEventsGroup's dedicated XREADGROUP connection this can safely
   * share a connection also used for other non-blocking commands (e.g. a service's own
   * `publisher`). Not shared with a `subscriber` connection, though, for the usual ioredis
   * subscribe-mode restriction. */
  redis: Redis;
  logger: Pick<Logger, 'error'>;
  /** How often to poll. Default 30s — matches consumeEventsGroup's own default claimIntervalMs;
   * these are both "how promptly should an operator notice something's wrong" tunables with the
   * same order-of-magnitude answer, so reusing the default keeps the two consistent without
   * needing its own separately-justified number. */
  intervalMs?: number;
  dlqStream?: string;
  eventsStream?: string;
}

export interface EventStreamMetricsPollerHandle {
  stop: () => void;
}

/** Starts polling XLEN(dlqStream) and XINFO GROUPS(eventsStream) on an interval, feeding the
 * gauges above. Call once per process that wants to expose these — safe to call from multiple
 * services simultaneously (each just re-observes the same underlying Redis state independently),
 * though in practice one poller (e.g. core's) is enough since the numbers are stream-wide, not
 * per-consumer. */
export function startEventStreamMetricsPoller(
  options: EventStreamMetricsPollerOptions,
): EventStreamMetricsPollerHandle {
  const {
    redis,
    logger,
    intervalMs = 30_000,
    dlqStream = EVENTS_DLQ_STREAM,
    eventsStream = STREAM_EVENTS_STREAM,
  } = options;

  async function poll(): Promise<void> {
    try {
      currentDlqDepth = await redis.xlen(dlqStream);
      const since = String(Date.now() - RECENT_DLQ_MS); // entry ids begin with their time
      currentDlqRecent = (await redis.xrange(dlqStream, since, '+', 'COUNT', 1000)).length;
    } catch (err) {
      logger.error('failed to poll DLQ depth (XLEN)', { dlqStream, error: err });
    }
    try {
      const reply = await redis.xinfo('GROUPS', eventsStream);
      currentGroupMetrics = parseGroupsReply(reply);
    } catch (err) {
      // XINFO GROUPS fails with a "no such key" error if the stream doesn't exist yet (e.g. a
      // fresh install with no events published at all) — logged but not fatal, since the next
      // successful XADD will create it and the next poll tick will pick groups up correctly.
      logger.error('failed to poll consumer-group lag (XINFO GROUPS)', {
        eventsStream,
        error: err,
      });
    }
  }

  // Fire once immediately (rather than waiting a full intervalMs for the first data point) so a
  // service that just started reports real numbers right away, not zeros until the first tick.
  void poll();
  const timer = setInterval(() => void poll(), intervalMs);
  timer.unref(); // does not keep the process alive on its own — same convention as other loops

  return {
    stop: () => clearInterval(timer),
  };
}
