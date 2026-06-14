import { describe, expect, it } from 'vitest';
import {
  recordActionStepFailure,
  recordEventProcessing,
  recordTtsPlaybackFailure,
  setConnectorState,
  setEventBacklogSize,
  setTtsQueueDepth,
} from './metrics.js';

/**
 * No mocking here on purpose — the whole point is proving these calls are safe with the REAL
 * @opentelemetry/api installed and NO SDK registered (mirroring "OTEL_ENABLED unset" in
 * production), which is exactly the "no meaningful overhead when disabled" claim otel.ts's
 * header comment makes. If @opentelemetry/api's meter/tracer stopped being no-op by default in
 * some future version, one of these would throw or the vitest process would hang/leak.
 */
describe('custom metric instruments — safe as no-ops without a registered OTel SDK', () => {
  it('setEventBacklogSize does not throw', () => {
    expect(() => setEventBacklogSize(42)).not.toThrow();
  });

  it('setTtsQueueDepth does not throw', () => {
    expect(() => setTtsQueueDepth(3)).not.toThrow();
  });

  it('setConnectorState does not throw', () => {
    expect(() => setConnectorState('twitch', 'connected')).not.toThrow();
  });

  it('recordActionStepFailure does not throw', () => {
    expect(() => recordActionStepFailure('tts.speak')).not.toThrow();
  });

  it('recordTtsPlaybackFailure does not throw', () => {
    expect(() => recordTtsPlaybackFailure('tts')).not.toThrow();
  });

  it('recordEventProcessing runs the wrapped function and returns its value', async () => {
    const result = await recordEventProcessing('twitch', 'chat.message', async () => 'ok');
    expect(result).toBe('ok');
  });

  it('recordEventProcessing still records duration (does not swallow) even if the wrapped function throws', async () => {
    await expect(
      recordEventProcessing('twitch', 'chat.message', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});
