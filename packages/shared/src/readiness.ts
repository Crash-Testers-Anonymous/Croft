/**
 * Dependency-aware readiness check, shared so every backend service can expose a real GET /ready
 * instead of the liveness-only GET /health (which only proves the process is up, not that it can
 * actually serve a request — see http-auth.ts's DEFAULT_PUBLIC_PATHS, which both routes share).
 *
 * Framework-agnostic like http-auth.ts: expressed only in terms of the minimal response shape a
 * handler needs, so `shared` doesn't have to depend on express — or on pg/ioredis, which is why
 * the actual Postgres/Redis pings are defined per-service and passed in as `check` functions.
 */

export interface MinimalReadinessResponse {
  status(code: number): MinimalReadinessResponse;
  json(body: unknown): MinimalReadinessResponse;
}

export interface ReadinessCheck {
  /** Reported in the JSON body, e.g. "postgres", "redis", "core". */
  name: string;
  /** Resolves if the dependency is reachable, rejects (any reason) otherwise. */
  check: () => Promise<unknown>;
  /**
   * Required dependencies (the default) fail the whole response with 503 when unreachable.
   * Optional dependencies — e.g. a specific streaming platform's API — are still reported, but
   * an outage there shouldn't pull a pod that can otherwise serve traffic out of rotation.
   */
  required?: boolean;
}

export interface ReadinessCheckResult {
  name: string;
  ok: boolean;
  required: boolean;
  error?: string;
}

export interface ReadinessBody {
  status: 'ok' | 'not ready';
  checks: ReadinessCheckResult[];
}

const DEFAULT_CHECK_TIMEOUT_MS = 3000;

/**
 * Races `promise` against a timeout so one hung dependency can't hang the whole /ready response
 * — an unresponsive readiness probe is as bad as a wrong one, since k8s just times out the HTTP
 * call anyway and the pod sits in an ambiguous state for longer than it needs to.
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} check timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Returns an Express-shaped GET /ready handler. Runs every check concurrently, each independently
 * timeboxed, and only fails the response (503) when a REQUIRED check fails. Never throws — a
 * failing check is captured into the result list, not forwarded to Express's error middleware.
 */
export function createReadinessHandler(
  checks: ReadinessCheck[],
  timeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
) {
  return async (_req: unknown, res: MinimalReadinessResponse): Promise<void> => {
    const results: ReadinessCheckResult[] = await Promise.all(
      checks.map(async ({ name, check, required = true }) => {
        try {
          await withTimeout(check(), timeoutMs, name);
          return { name, ok: true, required };
        } catch (err) {
          return {
            name,
            ok: false,
            required,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
    const failedRequired = results.filter((r) => !r.ok && r.required);
    const body: ReadinessBody = {
      status: failedRequired.length > 0 ? 'not ready' : 'ok',
      checks: results,
    };
    res.status(failedRequired.length > 0 ? 503 : 200).json(body);
  };
}
