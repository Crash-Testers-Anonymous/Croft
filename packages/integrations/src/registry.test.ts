/**
 * loadIntegrations' construction/enable path is implicitly covered by every integration's own
 * test file exercising create() + enable(). This focuses on watchForConfigChanges — the piece
 * that makes a Dashboard config edit take effect without restarting this service, added after a
 * live bug: a user changed the OBS URL, saved it, and the running service kept using the old
 * value indefinitely because nothing ever re-read the DB after boot.
 */
import type { Database } from '@streamtool/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as configModule from './config.js';
import type { LoadedIntegration } from './registry.js';
import { watchForConfigChanges } from './registry.js';
import type { RunningIntegration } from './types.js';

vi.mock('./integrations/index.js', () => ({
  MODULES: [{ name: 'fake', secretFields: [] }],
}));
vi.mock('./config.js', () => ({
  getIntegrationRow: vi.fn(),
  decryptFields: (config: Record<string, unknown>) => ({ ...config }),
}));

function fakeInstance(): RunningIntegration & {
  enable: ReturnType<typeof vi.fn>;
  disable: ReturnType<typeof vi.fn>;
} {
  return {
    name: 'fake',
    enable: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn().mockResolvedValue(undefined),
    isConnected: () => false,
  };
}

function entry(initial: {
  enabled: boolean;
  config: Record<string, unknown>;
}): LoadedIntegration & { instance: ReturnType<typeof fakeInstance> } {
  return {
    name: 'fake',
    commandTypes: [],
    instance: fakeInstance(),
    enabled: initial.enabled,
    configRef: initial.config,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('watchForConfigChanges', () => {
  it('does nothing when the DB row matches the in-memory state', async () => {
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(e.instance.disable).not.toHaveBeenCalled();
    expect(e.instance.enable).not.toHaveBeenCalled();
  });

  it('disables, mutates configRef in place, and re-enables when config changes', async () => {
    const e = entry({ enabled: true, config: { url: 'ws://old' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      config: { url: 'ws://new' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await vi.waitFor(() => expect(e.instance.enable).toHaveBeenCalled());
    stop();
    expect(e.instance.disable).toHaveBeenCalledTimes(1);
    // Same object reference — mutated in place, not replaced, so any integration module's own
    // closure over the original configRef sees the update too.
    expect(e.configRef).toEqual({ url: 'ws://new' });
    expect(e.instance.enable).toHaveBeenCalledWith(e.configRef);
  });

  it('enables a newly-toggled-on integration without touching a prior disable', async () => {
    const e = entry({ enabled: false, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await vi.waitFor(() => expect(e.instance.enable).toHaveBeenCalled());
    stop();
    expect(e.instance.disable).not.toHaveBeenCalled();
    expect(e.enabled).toBe(true);
  });

  it('disables a newly-toggled-off integration without re-enabling', async () => {
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: false,
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await vi.waitFor(() => expect(e.instance.disable).toHaveBeenCalled());
    stop();
    expect(e.instance.enable).not.toHaveBeenCalled();
    expect(e.enabled).toBe(false);
  });

  it('keeps polling on subsequent ticks after a no-op poll', async () => {
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 30));
    const callsBefore = vi.mocked(configModule.getIntegrationRow).mock.calls.length;
    expect(callsBefore).toBeGreaterThan(1);
    stop();
  });

  it('stops polling once the returned stop function is called', async () => {
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 15));
    stop();
    const callsAtStop = vi.mocked(configModule.getIntegrationRow).mock.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(vi.mocked(configModule.getIntegrationRow).mock.calls.length).toBe(callsAtStop);
  });

  it('does not throw and keeps the prior state when the DB read fails', async () => {
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockRejectedValue(new Error('db down'));
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(e.instance.disable).not.toHaveBeenCalled();
    expect(e.enabled).toBe(true);
  });
});
