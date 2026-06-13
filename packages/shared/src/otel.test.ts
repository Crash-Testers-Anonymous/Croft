import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nodeSdkCtor = vi.fn().mockImplementation(() => ({
  start: vi.fn(),
  shutdown: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@opentelemetry/sdk-node', () => ({
  NodeSDK: nodeSdkCtor,
}));
vi.mock('@opentelemetry/instrumentation-http', () => ({
  HttpInstrumentation: vi.fn(),
}));
vi.mock('@opentelemetry/instrumentation-express', () => ({
  ExpressInstrumentation: vi.fn(),
}));
vi.mock('@opentelemetry/instrumentation-pg', () => ({
  PgInstrumentation: vi.fn(),
}));
vi.mock('@opentelemetry/instrumentation-ioredis', () => ({
  IORedisInstrumentation: vi.fn(),
}));

describe('initOtel — opt-in gate', () => {
  const originalEnv = process.env.OTEL_ENABLED;

  beforeEach(async () => {
    nodeSdkCtor.mockClear();
    const { _resetOtelStateForTests } = await import('./otel.js');
    _resetOtelStateForTests();
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.OTEL_ENABLED;
    } else {
      process.env.OTEL_ENABLED = originalEnv;
    }
    // initOtel registers its own SIGTERM/SIGINT flush-on-exit handlers — clean up after every
    // test so they don't accumulate across cases (or fire for real if the test runner itself
    // sends one of these signals between files).
    process.removeAllListeners('SIGTERM');
    process.removeAllListeners('SIGINT');
  });

  it('does NOT construct a NodeSDK (and therefore never dynamically imports @opentelemetry/sdk-node) when OTEL_ENABLED is unset', async () => {
    delete process.env.OTEL_ENABLED;
    const { initOtel } = await import('./otel.js');

    await initOtel('core');

    expect(nodeSdkCtor).not.toHaveBeenCalled();
  });

  it('does NOT construct a NodeSDK when OTEL_ENABLED is set to anything other than the literal "true"', async () => {
    process.env.OTEL_ENABLED = '1';
    const { initOtel } = await import('./otel.js');

    await initOtel('core');

    expect(nodeSdkCtor).not.toHaveBeenCalled();

    process.env.OTEL_ENABLED = 'false';
    await initOtel('core');

    expect(nodeSdkCtor).not.toHaveBeenCalled();
  });

  it('constructs and starts a NodeSDK with the service name when OTEL_ENABLED=true', async () => {
    process.env.OTEL_ENABLED = 'true';
    const { initOtel } = await import('./otel.js');

    await initOtel('core');

    expect(nodeSdkCtor).toHaveBeenCalledTimes(1);
    expect(nodeSdkCtor).toHaveBeenCalledWith(expect.objectContaining({ serviceName: 'core' }));
    const instance = nodeSdkCtor.mock.results[0].value;
    expect(instance.start).toHaveBeenCalledTimes(1);
  });

  it('is idempotent — a second call in the same process does not construct a second NodeSDK', async () => {
    process.env.OTEL_ENABLED = 'true';
    const { initOtel } = await import('./otel.js');

    await initOtel('core');
    await initOtel('core');

    expect(nodeSdkCtor).toHaveBeenCalledTimes(1);
  });
});
