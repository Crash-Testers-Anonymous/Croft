import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import * as netGuard from '@streamtool/shared/net-guard';
import * as sandbox from '@streamtool/shared/sandbox';
import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';
import { MAX_DELAY_MS } from './shared.js';

const publish = vi.fn().mockResolvedValue(1);
const fakePublisher = { publish } as unknown as Redis;
const wsBroadcast = vi.fn();

registerBuiltinSteps({
  db: {} as never,
  publisher: fakePublisher,
  wsBroadcast,
});

function makeEvent(overrides: Partial<StreamEvent['data']> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: overrides,
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

beforeEach(() => {
  publish.mockClear();
  wsBroadcast.mockClear();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('websocket.broadcast', () => {
  const step = actionStepRegistry.get('websocket.broadcast')!;

  it('broadcasts params.payload when present', async () => {
    const result = await step.execute(makeContext(makeEvent()), { payload: { hello: 'world' } });
    expect(wsBroadcast).toHaveBeenCalledWith({ hello: 'world' });
    expect(result).toEqual({ ok: true });
  });

  it('falls back to the whole params object when payload is absent', async () => {
    await step.execute(makeContext(makeEvent()), { foo: 'bar' });
    expect(wsBroadcast).toHaveBeenCalledWith({ foo: 'bar' });
  });
});

describe('delay', () => {
  const step = actionStepRegistry.get('delay')!;

  it('waits for the requested duration', async () => {
    vi.useFakeTimers();
    const promise = step.execute(makeContext(makeEvent()), { ms: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ ok: true });
  });

  it('clamps a negative ms to 0', async () => {
    vi.useFakeTimers();
    const promise = step.execute(makeContext(makeEvent()), { ms: -500 });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ ok: true });
  });

  it('clamps an excessive ms to MAX_DELAY_MS (prevents a malicious/buggy action from stalling the pool forever)', async () => {
    vi.useFakeTimers();
    const promise = step.execute(makeContext(makeEvent()), { ms: MAX_DELAY_MS * 100 });
    await vi.advanceTimersByTimeAsync(MAX_DELAY_MS);
    expect(await promise).toEqual({ ok: true });
  });
});

describe('conditional', () => {
  const step = actionStepRegistry.get('conditional')!;

  it('reports matched:true when the field equals the expected value', async () => {
    const result = await step.execute(makeContext(makeEvent({ level: 5 })), {
      field: 'level',
      equals: 5,
    });
    expect(result).toEqual({ ok: true, output: { matched: true } });
  });

  it('reports matched:false when the field does not equal the expected value', async () => {
    const result = await step.execute(makeContext(makeEvent({ level: 5 })), {
      field: 'level',
      equals: 6,
    });
    expect(result).toEqual({ ok: true, output: { matched: false } });
  });
});

describe('http.request', () => {
  const step = actionStepRegistry.get('http.request')!;

  // misc.ts routes the actual request through net-guard.ts's guardedFetch (C4 — validates AND
  // pins the connection's DNS resolution in one call) rather than a separate assertPublicUrl
  // check followed by a plain global fetch, so this mocks guardedFetch directly instead of
  // stubbing global fetch + assertPublicUrl independently.
  it('calls guardedFetch (the SSRF-guarded fetch) with the given URL', async () => {
    const guardedFetchSpy = vi
      .spyOn(netGuard, 'guardedFetch')
      .mockResolvedValue({ ok: true, status: 200 } as Response);
    const result = await step.execute(makeContext(makeEvent()), { url: 'https://example.com' });
    expect(guardedFetchSpy).toHaveBeenCalledWith(
      'https://example.com',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result).toEqual({ ok: true, output: { status: 200 } });
  });

  it('rejects when guardedFetch throws — the SSRF guard is fail-closed', async () => {
    vi.spyOn(netGuard, 'guardedFetch').mockRejectedValue(new Error('blocked: private address'));
    const result = await step.execute(makeContext(makeEvent()), { url: 'http://169.254.169.254/' });
    expect(result).toEqual({ ok: false, error: 'blocked: private address' });
  });

  it('reports ok:false with the response status for a non-2xx response', async () => {
    vi.spyOn(netGuard, 'guardedFetch').mockResolvedValue({ ok: false, status: 500 } as Response);
    const result = await step.execute(makeContext(makeEvent()), { url: 'https://example.com' });
    expect(result).toEqual({ ok: false, output: { status: 500 } });
  });
});

describe('code.execute', () => {
  const step = actionStepRegistry.get('code.execute')!;

  it('runs the sandbox and forwards its logs to context.log', async () => {
    vi.spyOn(sandbox, 'runSandboxedCode').mockResolvedValue({
      ok: true,
      returnValue: 42,
      logs: ['first log line'],
    });
    const context = makeContext(makeEvent());
    const result = await step.execute(context, { code: 'return 42;' });
    expect(result).toEqual({ ok: true, output: 42 });
    expect(context.log).toHaveBeenCalledWith('[code.execute] first log line');
  });

  it('surfaces a sandbox error as ok:false', async () => {
    vi.spyOn(sandbox, 'runSandboxedCode').mockResolvedValue({
      ok: false,
      error: 'ReferenceError: x is not defined',
      logs: [],
    });
    const result = await step.execute(makeContext(makeEvent()), { code: 'x;' });
    expect(result).toEqual({ ok: false, error: 'ReferenceError: x is not defined' });
  });
});
