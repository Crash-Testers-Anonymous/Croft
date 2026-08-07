/**
 * Coverage for runSandboxedCode()'s execution contract: normal success/error results, console.log
 * capture, the variables.get/set + emit RPC bridge to the caller's real globals, non-serializable
 * return values, and — the reason this file exists post-C2 — that BOTH a synchronous infinite
 * loop and an ASYNC one (`while (true) { await null; }`) are actually killed by the timeout.
 *
 * Uses real worker_threads Workers (no mocking) — spinning one up per call is fast (a few ms) and
 * this is the exact mechanism under test: a mocked worker couldn't prove `worker.terminate()`
 * really stops a runaway task, which is the whole point of the fix documented at the top of
 * sandbox.ts. See that file's comment for why the previous same-thread `vm` timeout could never
 * interrupt the async case: an unyielding microtask loop starves the very macrotask queue the old
 * watchdog's `setTimeout` needed to fire on.
 */
import { describe, expect, it, vi } from 'vitest';
import { runSandboxedCode, type SandboxGlobals } from './sandbox.js';

function globals(overrides: Partial<SandboxGlobals> = {}): SandboxGlobals {
  return {
    event: { type: 'chat.message' },
    variables: {
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => undefined),
    },
    emit: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('runSandboxedCode — normal execution', () => {
  it("returns ok:true with the code's return value", async () => {
    const result = await runSandboxedCode('return 1 + 1;', globals());
    expect(result).toEqual({ ok: true, error: undefined, logs: [], returnValue: 2 });
  });

  it('await works against the injected globals inside the async IIFE wrapper', async () => {
    const result = await runSandboxedCode(
      'const x = await Promise.resolve(5); return x * 2;',
      globals(),
    );
    expect(result).toEqual({ ok: true, error: undefined, logs: [], returnValue: 10 });
  });

  it('captures console.log calls into logs instead of the real console', async () => {
    const result = await runSandboxedCode('console.log("hello", 42); return null;', globals());
    expect(result.logs).toEqual(['hello 42']);
  });

  it('captures console.error calls with an [error] prefix', async () => {
    const result = await runSandboxedCode('console.error("bad thing"); return null;', globals());
    expect(result.logs).toEqual(['[error] bad thing']);
  });

  it('makes `event` available as injected data, not a live reference the code could mutate back', async () => {
    const result = await runSandboxedCode(
      'return event.type;',
      globals({ event: { type: 'follow' } }),
    );
    expect(result.returnValue).toBe('follow');
  });
});

describe('runSandboxedCode — error handling', () => {
  it('returns ok:false with the error message when the code throws synchronously', async () => {
    const result = await runSandboxedCode('throw new Error("boom");', globals());
    expect(result).toEqual({ ok: false, error: 'boom', logs: [] });
  });

  it('returns ok:false with the error message when the code rejects asynchronously', async () => {
    const result = await runSandboxedCode(
      'await Promise.reject(new Error("async boom"));',
      globals(),
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe('async boom');
  });

  it('a syntax error in the code is reported as a normal ok:false result, not an unhandled crash', async () => {
    const result = await runSandboxedCode('this is not valid javascript(((', globals());
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('a non-structured-cloneable return value is reported as ok:false rather than hanging', async () => {
    const result = await runSandboxedCode('return function notCloneable() {};', globals());
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/could not be serialized/);
  });
});

describe('runSandboxedCode — variables/emit RPC bridge', () => {
  it('variables.get calls are forwarded to the real callback with scope/key/userId and the resolved value comes back', async () => {
    const get = vi.fn(
      async (scope: string, key: string, userId?: string) => `${scope}:${key}:${userId}`,
    );
    const result = await runSandboxedCode(
      'return await variables.get("user", "points", "u1");',
      globals({ variables: { get, set: vi.fn(async () => undefined) } }),
    );
    expect(get).toHaveBeenCalledWith('user', 'points', 'u1');
    expect(result.returnValue).toBe('user:points:u1');
  });

  it('variables.set forwards scope/key/value/userId and resolves once the real setter resolves', async () => {
    const set = vi.fn(async () => undefined);
    const result = await runSandboxedCode(
      'await variables.set("global", "counter", 7); return "done";',
      globals({ variables: { get: vi.fn(async () => undefined), set } }),
    );
    expect(set).toHaveBeenCalledWith('global', 'counter', 7, undefined);
    expect(result.returnValue).toBe('done');
  });

  it('emit forwards the event object to the real emit callback', async () => {
    const emit = vi.fn(async () => undefined);
    await runSandboxedCode(
      'await emit({ type: "custom.thing", data: { a: 1 } }); return null;',
      globals({ emit }),
    );
    expect(emit).toHaveBeenCalledWith({ type: 'custom.thing', data: { a: 1 } });
  });

  it('propagates a real variables.get rejection back into the sandboxed code as a catchable error', async () => {
    const get = vi.fn(async () => {
      throw new Error('db unreachable');
    });
    const result = await runSandboxedCode(
      'try { await variables.get("global", "x"); return "unreachable"; } catch (err) { return "caught: " + err.message; }',
      globals({ variables: { get, set: vi.fn(async () => undefined) } }),
    );
    expect(result.returnValue).toBe('caught: db unreachable');
  });
});

describe('runSandboxedCode — timeout enforcement (C2 async-watchdog fix)', () => {
  it('kills a synchronous infinite loop within the timeout', async () => {
    const start = Date.now();
    const result = await runSandboxedCode('while (true) {}', globals(), 300);
    expect(result).toEqual({ ok: false, error: 'code.execute exceeded 300ms timeout', logs: [] });
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('kills an ASYNC infinite loop within the timeout — the bug the old same-thread vm timeout could not catch', async () => {
    const start = Date.now();
    const result = await runSandboxedCode('while (true) { await null; }', globals(), 300);
    expect(result).toEqual({ ok: false, error: 'code.execute exceeded 300ms timeout', logs: [] });
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('a runaway async loop does not block a concurrently-running sandboxed call from completing quickly', async () => {
    const runaway = runSandboxedCode('while (true) { await null; }', globals(), 500);
    const quick = runSandboxedCode('return 42;', globals());
    const [runawayResult, quickResult] = await Promise.all([runaway, quick]);
    expect(quickResult).toEqual({ ok: true, error: undefined, logs: [], returnValue: 42 });
    expect(runawayResult.ok).toBe(false);
  });

  it('does not time out well-behaved code that finishes comfortably inside the limit', async () => {
    const result = await runSandboxedCode(
      'const x = await Promise.resolve(1); const y = await Promise.resolve(x + 1); return y;',
      globals(),
      2000,
    );
    expect(result).toEqual({ ok: true, error: undefined, logs: [], returnValue: 2 });
  });
});

describe('runSandboxedCode — isolation between concurrent/sequential calls', () => {
  it('two concurrent calls use their own independent variables mocks without cross-talk', async () => {
    const getA = vi.fn(async () => 'value-a');
    const getB = vi.fn(async () => 'value-b');
    const [resultA, resultB] = await Promise.all([
      runSandboxedCode(
        'return await variables.get("global", "k");',
        globals({ variables: { get: getA, set: vi.fn(async () => undefined) } }),
      ),
      runSandboxedCode(
        'return await variables.get("global", "k");',
        globals({ variables: { get: getB, set: vi.fn(async () => undefined) } }),
      ),
    ]);
    expect(resultA.returnValue).toBe('value-a');
    expect(resultB.returnValue).toBe('value-b');
  });

  it('has no access to the injected globals from a previous call (no shared state across invocations)', async () => {
    await runSandboxedCode('globalThis.leaked = "should not persist";', globals());
    const result = await runSandboxedCode(
      'return typeof globalThis.leaked === "undefined" ? "clean" : "leaked";',
      globals(),
    );
    expect(result.returnValue).toBe('clean');
  });
});
