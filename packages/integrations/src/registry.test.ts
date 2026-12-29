/**
 * loadIntegrations' construction/enable path is implicitly covered by every integration's own
 * test file exercising create() + enable(). This focuses on watchForConfigChanges — the piece
 * that makes a Dashboard config edit take effect without restarting this service, added after a
 * live bug: a user changed the OBS URL, saved it, and the running service kept using the old
 * value indefinitely because nothing ever re-read the DB after boot — plus loadIntegrations'
 * built-in/user-integration merge-and-collision-guard behavior (see user-integrations.ts for the
 * discovery side, covered separately in user-integrations.test.ts).
 */
import type { Database } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as configModule from './config.js';
import type { LoadedIntegration } from './registry.js';
import { getActiveModules, loadIntegrations, watchForConfigChanges } from './registry.js';
import type { IntegrationModule, RunningIntegration } from './types.js';
import * as userIntegrationsModule from './user-integrations.js';

vi.mock('./integrations/index.js', () => ({
  MODULES: [{ name: 'fake', secretFields: [] }],
}));
vi.mock('./config.js', () => ({
  getIntegrationRow: vi.fn(),
  decryptFields: (config: Record<string, unknown>) => ({ ...config }),
}));
vi.mock('./user-integrations.js', () => ({
  loadUserIntegrations: vi.fn().mockResolvedValue([]),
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

describe('loadIntegrations — built-in + user-integration module merge', () => {
  function fakeUserIntegrationModule(name: string): IntegrationModule {
    return {
      name,
      create: () => ({
        name,
        async enable() {},
        async disable() {},
        isConnected: () => false,
      }),
    };
  }

  it('merges built-in MODULES with plugin-discovered modules', async () => {
    vi.mocked(userIntegrationsModule.loadUserIntegrations).mockResolvedValue([
      fakeUserIntegrationModule('custom-thing'),
    ]);
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue(undefined);

    const loaded = await loadIntegrations({} as Database, {} as Redis, '/user-integrations');

    expect(loaded.map((l) => l.name).sort()).toEqual(['custom-thing', 'fake']);
    expect(
      getActiveModules()
        .map((m) => m.name)
        .sort(),
    ).toEqual(['custom-thing', 'fake']);
  });

  it('refuses to load a user integration whose name collides with a built-in, keeping the built-in', async () => {
    vi.mocked(userIntegrationsModule.loadUserIntegrations).mockResolvedValue([
      fakeUserIntegrationModule('fake'),
    ]);
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue(undefined);

    const loaded = await loadIntegrations({} as Database, {} as Redis, '/user-integrations');

    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe('fake');
  });

  it('still loads built-ins if user-integration discovery itself throws', async () => {
    vi.mocked(userIntegrationsModule.loadUserIntegrations).mockRejectedValue(
      new Error('disk error'),
    );
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue(undefined);

    const loaded = await loadIntegrations({} as Database, {} as Redis, '/user-integrations');

    expect(loaded.map((l) => l.name)).toEqual(['fake']);
  });
});

describe('watchForConfigChanges', () => {
  it('does nothing when the DB row matches the in-memory state', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(e.instance.disable).not.toHaveBeenCalled();
    expect(e.instance.enable).not.toHaveBeenCalled();
  });

  it('disables, mutates configRef in place, and re-enables when config changes', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: true, config: { url: 'ws://old' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
      config: { url: 'ws://new' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await vi.waitFor(() => expect(e.instance.enable).toHaveBeenCalled());
    stop();
    expect(e.instance.disable).toHaveBeenCalledTimes(1);
    // Same object reference — mutated in place, not replaced, so any integration module's own
    // closure over the original configRef sees the update too.
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    expect(e.configRef).toEqual({ url: 'ws://new' });
    expect(e.instance.enable).toHaveBeenCalledWith(e.configRef);
  });

  it('enables a newly-toggled-on integration without touching a prior disable', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: false, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await vi.waitFor(() => expect(e.instance.enable).toHaveBeenCalled());
    stop();
    expect(e.instance.disable).not.toHaveBeenCalled();
    expect(e.enabled).toBe(true);
  });

  it('disables a newly-toggled-off integration without re-enabling', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: false,
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await vi.waitFor(() => expect(e.instance.disable).toHaveBeenCalled());
    stop();
    expect(e.instance.enable).not.toHaveBeenCalled();
    expect(e.enabled).toBe(false);
  });

  it('keeps polling on subsequent ticks after a no-op poll', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
      config: { url: 'ws://a' },
    });
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 30));
    const callsBefore = vi.mocked(configModule.getIntegrationRow).mock.calls.length;
    expect(callsBefore).toBeGreaterThan(1);
    stop();
  });

  it('stops polling once the returned stop function is called', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: true,
      // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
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
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const e = entry({ enabled: true, config: { url: 'ws://a' } });
    vi.mocked(configModule.getIntegrationRow).mockRejectedValue(new Error('db down'));
    const stop = watchForConfigChanges({} as Database, [e], 5);
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(e.instance.disable).not.toHaveBeenCalled();
    expect(e.enabled).toBe(true);
  });
});

describe('modules that are only a list of instances', () => {
  const module = (instance: RunningIntegration): IntegrationModule => ({
    name: 'listed',
    instances: true,
    create: () => instance,
  });

  it('are on without a row of their own, unless switched off, and pick up changes by themselves', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const instance = { ...fakeInstance(), refresh };
    vi.mocked(userIntegrationsModule.loadUserIntegrations).mockResolvedValue([module(instance)]);
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue(undefined as never);

    const loaded = await loadIntegrations({} as Database, {} as Redis, '/x');
    const listed = loaded.filter((l) => l.name === 'listed');
    expect(listed[0].enabled).toBe(true);

    const stop = watchForConfigChanges({} as Database, listed, 5);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    vi.mocked(configModule.getIntegrationRow).mockResolvedValue({
      enabled: false,
      config: {},
    } as never);
    await vi.waitFor(() => expect(instance.disable).toHaveBeenCalled());
    stop();
    expect(listed[0].enabled).toBe(false);
  });
});
