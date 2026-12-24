/**
 * Sandboxed custom-code execution — the direct Streamer.bot equivalent of
 * "write your own C# code as an action". This is the priority deliverable
 * of Phase 13; everything else in the plugin SDK exists to make first-party
 * behavior swappable, but this is what lets a streamer extend the system
 * without waiting on a new first-party plugin at all.
 *
 * Implementation note / known limitation: streamer-authored code still runs
 * in Node's built-in `vm` module, not isolated-vm. `vm` context isolation is
 * NOT a hard security boundary — it blocks accidental global pollution, but
 * a sufficiently malicious script can still escape it and reach the real
 * `process` object (this is a well-documented gap in Node's vm module, not
 * specific to this code). isolated-vm gives real V8-isolate-level isolation
 * but requires native compilation (node-gyp) which complicates the Alpine
 * Docker build for every service that would depend on it. Since custom code
 * here is (in the common case) self-authored by the streamer running their
 * own instance, this tradeoff is acceptable for now — flagged here so it
 * isn't forgotten if this project ever needs to run untrusted code from
 * someone other than the instance's own operator (e.g. a shared/imported
 * community action).
 *
 * C2 async-watchdog fix: the code under test runs inside a `worker_threads`
 * Worker rather than directly on the calling thread. This does NOT add a
 * security boundary (the worker has the same `process`-reachable `vm` escape
 * as before) — its only job is to make the timeout enforceable at all. The
 * previous implementation raced the sandboxed promise against a `setTimeout`
 * on the SAME thread: `vm`'s own `timeout` option only interrupts
 * *synchronous* execution, so code wrapped in an async IIFE that always
 * yields via `await` (e.g. `while (true) { await null; }`) never returns
 * control to the event loop between microtask continuations. That starves
 * the very macrotask queue the watchdog's `setTimeout` needed to fire on, so
 * the "timeout" was structurally unable to ever run — the task burned a CPU
 * core forever. Running the script in a Worker means a stuck task can
 * actually be stopped with `worker.terminate()`, which forcibly halts the
 * worker's V8 isolate regardless of whether the code is spinning
 * synchronously or via an unyielding microtask loop.
 */
import { Worker } from 'node:worker_threads';

export interface SandboxRunResult {
  ok: boolean;
  error?: string;
  logs: string[];
  returnValue?: unknown;
}

export interface SandboxGlobals {
  event: unknown;
  variables: {
    get(scope: 'global' | 'user', key: string, userId?: string): Promise<unknown>;
    set(scope: 'global' | 'user', key: string, value: unknown, userId?: string): Promise<void>;
  };
  emit(event: Record<string, unknown>): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 5000;

type RpcMethod = 'variables.get' | 'variables.set' | 'emit';

interface RpcRequestMessage {
  type: 'rpc-request';
  id: number;
  method: RpcMethod;
  args: unknown[];
}

interface ResultMessage {
  type: 'result';
  ok: boolean;
  logs: string[];
  returnValue?: unknown;
  error?: string;
}

type WorkerMessage = RpcRequestMessage | ResultMessage;

/**
 * Runs entirely inside the worker thread (see `eval: true` below) — has no access to this
 * module's closure, only to `workerData` and `parentPort`. Kept as a plain string (not a separate
 * compiled file) so no extra build/packaging entry point is needed for every service that depends
 * on @streamtool/shared; `workerData.code` (the streamer-authored script) is passed as data, never
 * concatenated into this source string, so there's no additional injection surface here beyond
 * what the `vm` module itself already exposes once the code runs.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { createContext, Script } = require('node:vm');

const logs = [];
let nextRpcId = 0;
const pendingRpc = new Map();

function callRpc(method, args) {
  const id = nextRpcId++;
  return new Promise((resolve, reject) => {
    pendingRpc.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'rpc-request', id, method, args });
  });
}

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'rpc-response') return;
  const entry = pendingRpc.get(msg.id);
  if (!entry) return;
  pendingRpc.delete(msg.id);
  if (msg.error) entry.reject(new Error(msg.error));
  else entry.resolve(msg.result);
});

const sandboxConsole = {
  log: (...args) => logs.push(args.map(String).join(' ')),
  error: (...args) => logs.push('[error] ' + args.map(String).join(' ')),
};

const context = createContext({
  event: workerData.event,
  variables: {
    get: (scope, key, userId) => callRpc('variables.get', [scope, key, userId]),
    set: (scope, key, value, userId) => callRpc('variables.set', [scope, key, value, userId]),
  },
  emit: (evt) => callRpc('emit', [evt]),
  console: sandboxConsole,
});

const wrapped = '(async () => {\\n' + workerData.code + '\\n})()';

(async () => {
  let resultMessage;
  try {
    const script = new Script(wrapped, { filename: 'code.execute.js' });
    const returnValue = await script.runInContext(context);
    resultMessage = { type: 'result', ok: true, logs, returnValue };
  } catch (err) {
    resultMessage = { type: 'result', ok: false, logs, error: err && err.message };
  }
  try {
    parentPort.postMessage(resultMessage);
  } catch (postErr) {
    // The return value (or something nested in it) couldn't be structured-cloned across the
    // worker boundary (e.g. a function, a Map, a class instance) — surface that as a normal
    // sandbox error rather than letting the postMessage throw go unhandled.
    parentPort.postMessage({
      type: 'result',
      ok: false,
      logs,
      error: 'code.execute return value could not be serialized: ' + (postErr && postErr.message),
    });
  }
})();
`;

/**
 * Runs streamer-authored JS. Code is wrapped in an async IIFE so `await`
 * works against variables.get/emit. Whatever the code returns becomes
 * returnValue; console.log calls are captured into `logs` rather than
 * hitting the real console (surfaced in the Dashboard's step test-run UI).
 *
 * Every call spins up a fresh worker_threads Worker and tears it down before returning (success,
 * error, or timeout) — see this file's top comment for why a Worker is used at all. This is not
 * pooled/reused across calls: `code.execute` is not a hot path (one call per action-step
 * execution, not per event tick), and a fresh worker guarantees no state (globals, pending RPCs)
 * leaks between unrelated runs.
 */
export async function runSandboxedCode(
  code: string,
  globals: SandboxGlobals,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<SandboxRunResult> {
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { code, event: globals.event },
    });

    const finish = (result: SandboxRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeAllListeners();
      void worker.terminate();
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: `code.execute exceeded ${timeoutMs}ms timeout`, logs: [] });
    }, timeoutMs);

    worker.on('message', (msg: WorkerMessage) => {
      if (msg.type === 'rpc-request') {
        handleRpc(msg, globals)
          .then((result) => worker.postMessage({ type: 'rpc-response', id: msg.id, result }))
          .catch((err: Error) =>
            worker.postMessage({ type: 'rpc-response', id: msg.id, error: err.message }),
          );
        return;
      }
      if (msg.type === 'result') {
        finish({ ok: msg.ok, error: msg.error, logs: msg.logs, returnValue: msg.returnValue });
      }
    });

    // A worker can throw any value, not only an Error.
    worker.on('error', (err: unknown) => {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err), logs: [] });
    });

    worker.on('exit', (exitCode) => {
      // A clean exit always arrives via the 'message'->'result' path above and finish() has
      // already settled by then — this only fires for an exit that happened WITHOUT a result
      // message (e.g. the worker crashed some other way), since finish() itself calls
      // worker.terminate() only after already resolving.
      finish({
        ok: false,
        error: `sandbox worker exited unexpectedly (code ${exitCode})`,
        logs: [],
      });
    });
  });
}

async function handleRpc(msg: RpcRequestMessage, globals: SandboxGlobals): Promise<unknown> {
  const [a, b, c, d] = msg.args;
  switch (msg.method) {
    case 'variables.get':
      return globals.variables.get(a as 'global' | 'user', b as string, c as string | undefined);
    case 'variables.set':
      return globals.variables.set(a as 'global' | 'user', b as string, c, d as string | undefined);
    case 'emit':
      return globals.emit(a as Record<string, unknown>);
    default:
      throw new Error(`unknown sandbox RPC method: ${String(msg.method)}`);
  }
}
