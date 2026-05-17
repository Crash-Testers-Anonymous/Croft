/**
 * Sandboxed custom-code execution — the direct Streamer.bot equivalent of
 * "write your own C# code as an action". This is the priority deliverable
 * of Phase 13; everything else in the plugin SDK exists to make first-party
 * behavior swappable, but this is what lets a streamer extend the system
 * without waiting on a new first-party plugin at all.
 *
 * Implementation note / known limitation: this uses Node's built-in `vm`
 * module, not isolated-vm. `vm` context isolation is NOT a hard security
 * boundary — it blocks accidental global pollution and gives us a interrupt
 * timeout, but a sufficiently malicious script can still escape it (this is
 * a well-documented gap in Node's vm module, not specific to this code).
 * isolated-vm gives real V8-isolate-level isolation but requires native
 * compilation (node-gyp) which complicates the Alpine Docker build for
 * every service that would depend on it. Since custom code here is
 * self-authored by the streamer running their own instance (not arbitrary
 * third-party input), this tradeoff is acceptable for now — flagged here so
 * it isn't forgotten if this project ever needs to run untrusted code from
 * someone other than the instance's own operator.
 */
import { createContext, Script } from 'node:vm';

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

/**
 * Runs streamer-authored JS. Code is wrapped in an async IIFE so `await`
 * works against variables.get/emit. Whatever the code returns becomes
 * returnValue; console.log calls are captured into `logs` rather than
 * hitting the real console (surfaced in the Dashboard's step test-run UI).
 */
export async function runSandboxedCode(
  code: string,
  globals: SandboxGlobals,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<SandboxRunResult> {
  const logs: string[] = [];
  const sandboxConsole = {
    log: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
    error: (...args: unknown[]) => logs.push(`[error] ${args.map(String).join(' ')}`),
  };

  const context = createContext({
    event: globals.event,
    variables: globals.variables,
    emit: globals.emit,
    console: sandboxConsole,
  });

  const wrapped = `(async () => {\n${code}\n})()`;

  try {
    const script = new Script(wrapped, { filename: 'code.execute.js' });
    const resultPromise = script.runInContext(context, { timeout: timeoutMs }) as Promise<unknown>;
    const returnValue = await withTimeout(resultPromise, timeoutMs);
    return { ok: true, logs, returnValue };
  } catch (err) {
    return { ok: false, error: (err as Error).message, logs };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`code.execute exceeded ${ms}ms timeout`)), ms),
    ),
  ]);
}
