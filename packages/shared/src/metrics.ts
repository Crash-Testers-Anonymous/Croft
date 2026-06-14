/**
 * Custom OTel metric instruments for the domain-specific metrics the
 * observability review calls out that auto-instrumentation (see otel.ts)
 * has no generic equivalent for: core's event backlog, event-processing
 * duration, action failures by step type, TTS queue depth/playback
 * failures, and connector connection state. HTTP/Postgres/Redis
 * count/latency/error-rate are covered by auto-instrumentation instead —
 * see docs/observability.md for the full mapping.
 *
 * Deliberately NOT gated behind `if (OTEL_ENABLED)` at any call site.
 * `metrics.getMeter(...)` (from `@opentelemetry/api`) returns a real Meter
 * bound to a no-op MeterProvider until `initOtel()` (otel.ts) registers a
 * real one — every `.add()`/`.record()` call below is then an empty
 * function body (see @opentelemetry/api's NoopCounterMetric/
 * NoopHistogramMetric, confirmed by reading their source, not assumed).
 * This is what makes it safe for every service to import and call these
 * unconditionally regardless of whether OTEL_ENABLED is set.
 */
import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('@streamtool/shared');

// --- core: event backlog / processing duration / action failures ---

/** Current size of core's pending-event queue (ConcurrencyLimiter.pending) — an
 * observable gauge since it's a point-in-time value read on export, not something incremented/
 * decremented at call sites (unlike a counter). Call `setEventBacklogSize` whenever the backlog
 * size is checked/reported (see core/src/index.ts's existing EVENT_BACKLOG_WARN_THRESHOLD log). */
let currentEventBacklog = 0;
meter
  .createObservableGauge('streamtool_core_event_backlog', {
    description: 'Number of inbound StreamEvents queued for processing but not yet started',
  })
  .addCallback((observableResult) => {
    observableResult.observe(currentEventBacklog);
  });

export function setEventBacklogSize(size: number): void {
  currentEventBacklog = size;
}

const eventProcessingDuration = meter.createHistogram(
  'streamtool_core_event_processing_duration_ms',
  {
    description:
      'Time to evaluate an inbound StreamEvent against all enabled triggers and run any matched actions',
    unit: 'ms',
  },
);

/** Wraps handleInboundEvent's call site — records duration and increments a matched attribute
 * whether it succeeds or throws, since a failed event is still "processing time" that matters
 * for the backlog. */
export async function recordEventProcessing<T>(
  platform: string,
  eventType: string,
  fn: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    eventProcessingDuration.record(performance.now() - start, { platform, event_type: eventType });
  }
}

const actionFailures = meter.createCounter('streamtool_core_action_failures_total', {
  description: 'Action step failures, labeled by step type',
});

export function recordActionStepFailure(stepType: string): void {
  actionFailures.add(1, { step_type: stepType });
}

// --- tts: queue depth / playback failures ---

const ttsQueueDepth = meter.createObservableGauge('streamtool_tts_queue_depth', {
  description: 'Number of items currently pending in the TTS/SFX/media playback queue',
});
let currentTtsQueueDepth = 0;
ttsQueueDepth.addCallback((observableResult) => {
  observableResult.observe(currentTtsQueueDepth);
});

export function setTtsQueueDepth(depth: number): void {
  currentTtsQueueDepth = depth;
}

const ttsPlaybackFailures = meter.createCounter('streamtool_tts_playback_failures_total', {
  description: 'Queue items that failed to resolve/play, labeled by item type',
});

export function recordTtsPlaybackFailure(itemType: string): void {
  ttsPlaybackFailures.add(1, { item_type: itemType });
}

// --- connectors: connection state (twitch/youtube/tiktok/integrations) ---

export type ConnectorState = 'connected' | 'disconnected' | 'connecting' | 'error';

/** One gauge per (platform, state) pair, 1 when that state is current and 0 otherwise — the
 * standard OTel pattern for representing an enum-like state as a numeric gauge, since a single
 * gauge can't hold a string value. An operator graphs `streamtool_connector_state{state="connected"}`
 * per platform to see connect/disconnect/reconnect transitions over time. */
const connectorStateGauge = meter.createObservableGauge('streamtool_connector_state', {
  description: 'Connector connection state per platform (1 = current state, 0 = not current state)',
});

const connectorStates = new Map<string, ConnectorState>();

connectorStateGauge.addCallback((observableResult) => {
  const allStates: ConnectorState[] = ['connected', 'disconnected', 'connecting', 'error'];
  for (const [platform, current] of connectorStates) {
    for (const state of allStates) {
      observableResult.observe(state === current ? 1 : 0, { platform, state });
    }
  }
});

/** Call from each platform connector's connect/disconnect/error handlers (see
 * packages/twitch/src/index.ts, packages/tiktok/src/connection-manager.ts, etc.). */
export function setConnectorState(platform: string, state: ConnectorState): void {
  connectorStates.set(platform, state);
}
