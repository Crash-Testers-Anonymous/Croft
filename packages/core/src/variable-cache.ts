/**
 * Per-event-evaluation cache for variable reads (DB5 in ENGINEERING_REVIEW.md).
 *
 * Problem: conditions.ts's `evaluateConditionTree` calls `ctx.getVariable` once per `variable`
 * clause it visits, and a single incoming event is evaluated against EVERY enabled trigger's
 * condition tree (see executor.ts's `handleInboundEvent`). A moderately complex trigger set —
 * e.g. several triggers all gated on the same "sub_goal_progress" global variable — turns one
 * event into N sequential `repo.getVariable` Postgres round trips, repeated for every trigger.
 * On a busy stream (raids, chat floods) this is a real hot path.
 *
 * Fix: memoize `getVariable` reads for the lifetime of evaluating ONE event against the full
 * trigger set, nothing more. This is deliberately scoped to a single `handleInboundEvent` call —
 * a fresh `VariableReadCache` is constructed at the top of that function and discarded when it
 * returns. That scope was chosen (over a shared TTL cache spanning multiple events) because:
 *
 *   - It's correctness-preserving, not a staleness trade-off: within the time it takes to
 *     evaluate one event's triggers, a variable's value has no meaningful "staleness" — nothing
 *     in the system races to invalidate it mid-pass, since `variable.set` action steps only run
 *     AFTER a trigger has already matched and its action chain is executing (see
 *     executor.ts's `runAction`/`buildContext`, which intentionally does NOT go through this
 *     cache — a step chain's own `variable.get` after an earlier `variable.set` must see the
 *     fresh write, not a value memoized before the chain started).
 *   - It fully eliminates the reported problem (multiple sequential reads for the same event)
 *     without introducing any new risk: no TTL to tune, no invalidation hook to wire into
 *     `variable.set`, no window where two different events could observe different staleness
 *     depending on timing.
 *
 * A cross-event TTL cache (the review's "Option B") was considered and rejected for this reason:
 * it would need either a `variable.set` invalidation hook or a staleness window, both avoidable
 * given how cheap the in-pass memoization above already is relative to the actual DB round trips
 * it removes.
 */

/** Builds the composite key a (scope, key, userId) variable read is deduped under. Exported
 * mainly so tests can assert on it directly if needed. */
export function variableCacheKey(scope: 'global' | 'user', key: string, userId?: string): string {
  return `${scope}:${key}:${userId ?? ''}`;
}

/**
 * A `Map<string, Promise<unknown>>`-backed memoization for one event-evaluation pass.
 *
 * Storing the in-flight `Promise` (not just the resolved value) means concurrent callers asking
 * for the same key before the first read has resolved share that single query instead of each
 * firing their own — relevant if `handleInboundEvent`'s trigger loop, or `evaluateConditionTree`'s
 * AND/OR walk, is ever parallelized with `Promise.all` in the future. Today's loops are
 * sequential `for` loops, so the practical win right now is purely "same key requested twice
 * across two different triggers" — but caching the Promise costs nothing extra and makes the
 * cache safe to reuse if either loop becomes concurrent later.
 */
export class VariableReadCache {
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly load: (
      scope: 'global' | 'user',
      key: string,
      userId?: string,
    ) => Promise<unknown>,
  ) {}

  get(scope: 'global' | 'user', key: string, userId?: string): Promise<unknown> {
    const cacheKey = variableCacheKey(scope, key, userId);
    const existing = this.inflight.get(cacheKey);
    if (existing) return existing;
    const promise = this.load(scope, key, userId);
    this.inflight.set(cacheKey, promise);
    return promise;
  }
}
