/**
 * Shared Redis wrapper for `StreamEvent`/`OutboundCommand` traffic.
 *
 * Previously duplicated independently across packages/core, ai, overlays,
 * tts, integrations, twitch, and tiktok's own `redis.ts` files (see
 * docs/redis-streams-migration.md's Phase 0) — consolidated here so a
 * future transport change (Redis Streams, see that same doc's Phase 2) is
 * a one-file change instead of an eight-file one, and every consumer picks
 * it up by importing from @streamtool/shared rather than a hand-edited
 * local copy.
 *
 * Events (`StreamEvent`) are Streams-only: every consumer reads via its own
 * `consumeEventsGroup` consumer group (docs/redis-streams-migration.md
 * Phases 2–3 completed this — no more `PUBLISH streamtool:events` write or
 * pub/sub-based `subscribeToEvents` reader). Commands (`OutboundCommand`)
 * are still plain pub/sub via `publishCommand`/`subscribeToCommands` below —
 * out of scope for the Streams migration (see that doc's "Out of scope"
 * note): every command subscriber intentionally wants every command
 * addressed to its own `target`, which is pub/sub's actual broadcast
 * semantics, not a durability requirement Streams would improve on.
 *
 * Service-specific Redis usage (core's ACTIONS_CHANGED_CHANNEL cache-
 * invalidation ping and tryAcquireCooldown, tts's TTS_QUEUE_CHANNEL queue
 * state, integrations' webhook dedupe SET NX) stays local to those
 * packages — only the generic functions (create clients, publish events,
 * publish/subscribe commands, the Streams consumer-group loop) live here.
 */
import { Redis } from 'ioredis';
import { markChatterSeen } from './first-time-chatters.js';
import type { Logger } from './logger.js';
import {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  STREAM_EVENTS_STREAM,
  type StreamEvent,
} from './types.js';

export type { OutboundCommand, StreamEvent };
export { COMMANDS_CHANNEL, STREAM_EVENTS_STREAM };

/** Where `consumeEventsGroup` moves entries that have exceeded `maxDeliveries` (see below) rather
 * than retrying forever and head-of-line-blocking the `core-consumers` group. See
 * docs/redis-streams-migration.md Phase 2's "Recommend a max-delivery-count check ... moving
 * anything past N redeliveries to a `streamtool:events:dlq` stream" — this is that stream. */
export const EVENTS_DLQ_STREAM = 'streamtool:events:dlq';

/** Caps the events stream's length (approximate trimming via `~`, which lets Redis trim lazily
 * in whole macro-nodes instead of an exact-length trim on every XADD). Sized for "how much
 * history do we want survive-able across worst-case core downtime," not steady-state volume —
 * 50,000 entries comfortably covers a multi-hour outage/deploy window even during a raid-driven
 * event burst, while staying small enough that XRANGE/XLEN-based tooling and a future consumer
 * group backlog stay cheap to reason about. See docs/redis-streams-migration.md Phase 1. */
export const EVENTS_STREAM_MAXLEN = 50_000;

/** Single validated connection — the building block `createRedisClients` composes below, and
 * also what a service reaches for directly when it needs a THIRD connection with the same
 * REDIS_URL validation (e.g. `core`'s dedicated `XREADGROUP`-blocking connection for
 * `consumeEventsGroup`, which can't share the `publisher` or `subscriber` connection — see that
 * function's own doc comment for why). */
export function createRedisClient(url = process.env.REDIS_URL): Redis {
  if (!url) throw new Error('REDIS_URL is not set.');
  return new Redis(url);
}

/** Separate connections for pub vs sub — ioredis puts a subscriber connection into a mode
 * where it can only run (P)SUBSCRIBE/(P)UNSUBSCRIBE commands. */
export function createRedisClients(url = process.env.REDIS_URL) {
  const publisher = createRedisClient(url);
  const subscriber = createRedisClient(url);
  return { publisher, subscriber };
}

export async function publishCommand(publisher: Redis, command: OutboundCommand): Promise<void> {
  await publisher.publish(COMMANDS_CHANNEL, JSON.stringify(command));
}

/**
 * Publishes a StreamEvent to `streamtool:events:stream` via XADD. Every consumer (core, overlays,
 * ai, tts's chat-TTS) reads via its own Streams consumer group — see `consumeEventsGroup` below.
 *
 * Previously (docs/redis-streams-migration.md Phases 1–2) this also did a `PUBLISH
 * streamtool:events` alongside the XADD, dual-writing during the migration so pub/sub-based
 * consumers kept working while core switched over first. That PUBLISH — and the
 * `streamtool:events` channel/`subscribeToEvents` reader it fed — is gone now that every
 * consumer has migrated to a Streams consumer group (Phase 3).
 *
 * Also where `chat.message`/`chat.command` events get their `data.isFirstTimeChatter` flag
 * stamped on (see first-time-chatters.ts's own doc comment for the full "why here, not in core"
 * reasoning) — this is the one function every connector (twitch/youtube/tiktok, three separate
 * processes) calls before an event becomes durable, so it's the only place a cross-platform,
 * cross-process "have we seen this chatter yet this stream" check can live without needing the
 * three connectors to coordinate with each other directly.
 */
export async function publishEvent(
  publisher: Redis,
  event: Omit<StreamEvent, 'id' | 'timestamp'>,
): Promise<void> {
  const full: StreamEvent = {
    ...event,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  };
  if (full.type === 'chat.message' || full.type === 'chat.command') {
    (full.data as Record<string, unknown>).isFirstTimeChatter = await markChatterSeen(
      publisher,
      full.platform,
      full.source.userId,
    );
  }
  const payload = JSON.stringify(full);
  await publisher.xadd(
    STREAM_EVENTS_STREAM,
    'MAXLEN',
    '~',
    EVENTS_STREAM_MAXLEN,
    '*',
    'data',
    payload,
  );
}

/** Commands and events share one pub/sub connection cleanly via separate channel names. */
export function subscribeToCommands(
  subscriber: Redis,
  onCommand: (command: OutboundCommand) => void,
): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error(`failed to subscribe to ${COMMANDS_CHANNEL}:`, err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    try {
      onCommand(JSON.parse(message) as OutboundCommand);
    } catch (err) {
      console.error('failed to parse OutboundCommand from Redis:', err);
    }
  });
}

// --- Consumer-group read loop for STREAM_EVENTS_STREAM (Phase 2) ---
//
// See docs/redis-streams-migration.md Phase 2 for the full design rationale. Summary of the
// decisions baked into consumeEventsGroup below, since several of them aren't fully pinned down
// by that doc's own pseudocode sketch:
//
// - ACK semantics match the doc's explicit "XACK after handleInboundEvent resolves (success or
//   handled failure)": `onEvent` resolving — even if it internally caught and logged an error —
//   is treated as "done, ack it." Only an exception that escapes `onEvent` entirely (a bug outside
//   its own try/catch, or the process dying mid-await) leaves an entry unacked for redelivery.
//   This mirrors pub/sub's old behavior for ordinary handler failures (log and move on) while
//   still gaining real redelivery for the failure modes pub/sub could never recover from (a crashed
//   consumer, or a truly unexpected exception).
// - Prefetch (COUNT) is deliberately decoupled from processing concurrency: entries in a batch are
//   dispatched to `onEvent` concurrently (not one-at-a-time as the doc's sketch reads) so that
//   `core`'s own `ConcurrencyLimiter` — not this loop's batch size — is what bounds concurrent
//   DB-touching work. See packages/core/src/concurrency.ts and how packages/core/src/index.ts
//   wires `onEvent` to await `eventLimiter.run(...)`. That decoupling only bounds how much work
//   runs CONCURRENTLY, though — nothing stopped this loop from reading MORE batches while a slow
//   `onEvent` (or a saturated ConcurrencyLimiter queue) fell behind, so `maxInFlight` (see its own
//   doc comment above) caps how many dispatched-but-unresolved entries this loop will let pile up
//   in `inFlight` before it pauses XREADGROUP entirely — durable backpressure, since anything not
//   yet read simply stays in the stream rather than being pulled into process memory.
// - Stale-entry reclaim (XAUTOCLAIM's job) and dead-lettering (XPENDING's delivery-count field)
//   are combined into one periodic pass: entries idle past `claimIdleMs` get inspected via
//   XPENDING's extended form (which reports each entry's delivery count), anything already over
//   `maxDeliveries` goes straight to `EVENTS_DLQ_STREAM` instead of being reclaimed only to
//   immediately fail the same check again, and everything else is reclaimed via XCLAIM (which
//   conveniently returns the claimed entries' data directly, no follow-up read needed).
// - A "last handler error" map is kept in memory, best-effort, purely so a same-pod dead-letter
//   can attach a real error message. Redis's PEL has no field for this, and a durable per-entry
//   error history would need its own side channel (e.g. a Postgres row) — out of scope here. An
//   entry dead-lettered by a DIFFERENT pod (one that reclaimed it after this pod crashed) will
//   just get a generic "(unknown ...)" message instead, which is an accepted gap, not a bug.

export interface ConsumeEventsGroupOptions {
  /** Dedicated connection for this loop — must NOT be the `subscriber` client used for pub/sub
   * (ioredis puts that into subscribe-only mode) or a connection also used for other blocking
   * calls: `XREADGROUP ... BLOCK` occupies the connection for up to `blockMs` at a time, and Redis
   * won't interleave other commands on the same connection while a blocking call is outstanding.
   * Use `createRedisClient()` to make one. */
  redis: Redis;
  /** Consumer group name — shared across every replica that should split the stream's entries
   * between them (each entry goes to exactly one group member). */
  groupName: string;
  /** This process's name within the group — must be unique per group member so Redis can track a
   * separate pending-entries list (PEL) per consumer. See callers for the hostname+pid pattern. */
  consumerName: string;
  /** Called once per stream entry, in delivery order per-batch but concurrently across a batch
   * (see module doc comment above). Resolving = ack it; throwing = leave it pending for
   * redelivery. */
  onEvent: (event: StreamEvent) => Promise<void>;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** How long a single XREADGROUP call blocks waiting for new entries before returning empty and
   * looping again. Also (loosely) how promptly `stop()` takes effect, since the loop only checks
   * for a stop request between XREADGROUP calls. Default 5s, per docs/redis-streams-migration.md
   * Phase 2's sketch — short enough to keep shutdown snappy under the shared 10s graceful-shutdown
   * deadline (see shutdown.ts), long enough not to busy-poll Redis. */
  blockMs?: number;
  /** Max entries fetched per XREADGROUP call. Default 32 — deliberately the same as
   * CORE_MAX_CONCURRENT_EVENTS' own default, though (per the module comment above) this number no
   * longer directly controls processing concurrency, only how many entries can be in flight
   * awaiting a limiter slot at once. */
  count?: number;
  /** How long an entry must sit unacked in a consumer's PEL before it's treated as
   * possibly-abandoned (consumer crashed/OOMed mid-processing) and considered for reclaim.
   * Default 30s: three times core's own 10s graceful-shutdown deadline (see shutdown.ts), on the
   * theory that a consumer's own crash-to-restart cycle plus normal handler latency should
   * comfortably fit inside that window, while still reclaiming a genuinely dead consumer's work
   * well before an operator would otherwise notice via XPENDING-based alerting (see docs/
   * redis-streams-migration.md's Operational notes). Neither the design doc nor any other
   * existing tunable in this codebase pins an exact number — this is a documented judgment call,
   * not a measured value. */
  claimIdleMs?: number;
  /** How often (wall-clock, checked between XREADGROUP calls) the reclaim/dead-letter pass runs.
   * Default matches claimIdleMs — no point checking more often than entries can even become
   * eligible. */
  claimIntervalMs?: number;
  /** Max pending entries inspected per reclaim pass, via XPENDING's COUNT — bounds the cost of a
   * single pass if the PEL has grown large (e.g. after an extended outage). Default 50. */
  claimBatchSize?: number;
  /** Delivery attempts (including the first) an entry gets before it's moved to
   * EVENTS_DLQ_STREAM instead of retried again. Default 5 — the doc's own suggestion
   * ("something reasonable like 5"), generous enough to survive a brief downstream blip (e.g. a
   * few seconds of Postgres unavailability) without dead-lettering good events, small enough that
   * a genuinely malformed/poison entry doesn't loop for a long time first. */
  maxDeliveries?: number;
  /** Stream entries are moved to on dead-letter. Default EVENTS_DLQ_STREAM. */
  dlqStream?: string;
  /** Backpressure ceiling: once `inFlight.size` (entries dispatched to `onEvent` but not yet
   * resolved) reaches this many, the loop stops calling XREADGROUP for more until it drops back
   * below. Without this, prefetch (`count`) bounds how many entries arrive per READ, but nothing
   * bounds how many READs can pile up ahead of a slow `onEvent` — e.g. core's `onEvent` awaits
   * `eventLimiter.run(...)` (see packages/core/src/concurrency.ts), and that limiter's own queue
   * has no ceiling, so a sustained event flood faster than the limiter drains would otherwise
   * grow that queue (and this loop's `inFlight` set) without bound until the process OOMs — the
   * exact failure mode Streams was meant to avoid, just moved from "unbounded pub/sub handler"
   * to "unbounded XREADGROUP loop." Bounding here instead of inside `ConcurrencyLimiter` itself
   * keeps the backpressure decision where the durability already lives: entries left unread
   * simply stay in the stream (safe, replayable) rather than being pulled into process memory
   * and queued there. Default 4x `count` — generous headroom over one batch so a brief onEvent
   * slowdown doesn't stall reads on every single dispatch, while still capping runaway growth
   * during a sustained flood (a raid, a gift-sub bomb) at a bounded multiple of the prefetch
   * size instead of "however many events Redis was asked to deliver before anyone noticed." */
  maxInFlight?: number;
  /** How often (while backpressured) the loop re-checks whether `inFlight.size` has dropped
   * below `maxInFlight`. Short enough that reads resume promptly once the limiter drains, long
   * enough not to busy-poll a JS `Set`'s `.size` getter needlessly. Default 50ms. */
  backpressurePollMs?: number;
}

export interface ConsumeEventsGroupHandle {
  /** Resolves once the loop has stopped pulling new entries (via `stop()`) AND every entry
   * dispatched from the last batch it read has been acked or dead-lettered. Rejects if the loop
   * hit an error it couldn't recover from (e.g. `XGROUP CREATE` failing for a reason other than
   * BUSYGROUP). Await this from a graceful-shutdown `onStop` hook alongside calling `stop()`. */
  done: Promise<void>;
  /** Requests the loop stop pulling new entries after its current XREADGROUP call returns.
   * Idempotent; does not itself wait for in-flight entries — await `done` for that. */
  stop: () => void;
}

type StreamEntries = Array<[id: string, fields: string[]]>;
type XReadGroupReply = Array<[stream: string, entries: StreamEntries]> | null;
type XPendingRow = [id: string, consumer: string, idleMs: number, deliveryCount: number];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Consumer-group read loop for STREAM_EVENTS_STREAM — the transport `core` uses in Phase 2 of
 * docs/redis-streams-migration.md instead of `subscribeToEvents`'s PUBLISH/SUBSCRIBE. See the
 * module comment above this function for the design decisions baked in here.
 */
export function consumeEventsGroup(options: ConsumeEventsGroupOptions): ConsumeEventsGroupHandle {
  const {
    redis,
    groupName,
    consumerName,
    onEvent,
    logger,
    blockMs = 5000,
    count = 32,
    claimIdleMs = 30_000,
    claimIntervalMs = 30_000,
    claimBatchSize = 50,
    maxDeliveries = 5,
    dlqStream = EVENTS_DLQ_STREAM,
    maxInFlight = count * 4,
    backpressurePollMs = 50,
  } = options;

  let stopped = false;
  const inFlight = new Set<Promise<void>>();
  // Best-effort, in-memory, per-entry last error text — see module comment above for why this
  // can't be a durable/cross-pod source of truth.
  const lastErrors = new Map<string, string>();

  async function deadLetter(id: string, deliveryCount: number, lastError: string | undefined) {
    const range = await redis.xrange(STREAM_EVENTS_STREAM, id, id);
    const fields = range[0]?.[1] ?? [];
    await redis.xadd(
      dlqStream,
      '*',
      'originalId',
      id,
      'deliveryCount',
      String(deliveryCount),
      'lastError',
      lastError ?? '(unknown — reclaimed/dead-lettered by a different consumer or process restart)',
      ...fields,
    );
    await redis.xack(STREAM_EVENTS_STREAM, groupName, id);
    lastErrors.delete(id);
    logger.error(`event ${id} exceeded max delivery attempts, moved to dead-letter stream`, {
      eventId: id,
      deliveryCount,
      maxDeliveries,
      dlqStream,
    });
  }

  /** Looks up one entry's own delivery count via XPENDING's extended form, so a failure can be
   * dead-lettered immediately by the SAME consumer that just failed it, without waiting for the
   * next periodic reclaimStale() pass. Returns undefined if the entry isn't pending anymore
   * (e.g. a concurrent reclaim already handled it) or the lookup itself failed. */
  async function deliveryCountFor(id: string): Promise<number | undefined> {
    try {
      const res = (await redis.xpending(STREAM_EVENTS_STREAM, groupName, 'IDLE', 0, id, id, 1)) as
        | XPendingRow[]
        | null;
      return res?.[0] ? Number(res[0][3]) : undefined;
    } catch (err) {
      logger.error('XPENDING lookup failed while checking an entry delivery count', {
        eventId: id,
        error: err,
      });
      return undefined;
    }
  }

  async function handleEntry(id: string, event: StreamEvent): Promise<void> {
    try {
      await onEvent(event);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastErrors.set(id, message);
      logger.error(`event ${id} handler failed, leaving unacked for retry`, {
        eventId: id,
        error: err,
      });
      const deliveryCount = await deliveryCountFor(id);
      if (deliveryCount !== undefined && deliveryCount >= maxDeliveries) {
        await deadLetter(id, deliveryCount, lastErrors.get(id)).catch((dlqErr) =>
          logger.error(`failed to dead-letter event ${id} after handler failure`, {
            eventId: id,
            error: dlqErr,
          }),
        );
      }
      return; // no XACK — reclaimStale()'s periodic XPENDING/XCLAIM pass (or the immediate
      // dead-letter above) is what resolves this, not a plain infinite-retry loop.
    }
    lastErrors.delete(id);
    await redis.xack(STREAM_EVENTS_STREAM, groupName, id);
  }

  function dispatch(id: string, fields: string[]): void {
    const dataIdx = fields.indexOf('data');
    const raw = dataIdx === -1 ? undefined : fields[dataIdx + 1];
    if (raw === undefined) {
      logger.error(
        `stream entry ${id} missing its 'data' field, acking to avoid a stuck PEL entry`,
        {
          eventId: id,
        },
      );
      void redis.xack(STREAM_EVENTS_STREAM, groupName, id).catch(() => {});
      return;
    }
    let event: StreamEvent;
    try {
      event = JSON.parse(raw) as StreamEvent;
    } catch (err) {
      logger.error(
        `failed to parse StreamEvent for entry ${id}, acking to avoid a stuck PEL entry`,
        {
          eventId: id,
          error: err,
        },
      );
      void redis.xack(STREAM_EVENTS_STREAM, groupName, id).catch(() => {});
      return;
    }
    const task = handleEntry(id, event).finally(() => inFlight.delete(task));
    inFlight.add(task);
  }

  async function reclaimStale(): Promise<void> {
    let pending: XPendingRow[] | null;
    try {
      pending = (await redis.xpending(
        STREAM_EVENTS_STREAM,
        groupName,
        'IDLE',
        claimIdleMs,
        '-',
        '+',
        claimBatchSize,
      )) as XPendingRow[] | null;
    } catch (err) {
      logger.error('XPENDING failed during stale-entry reclaim pass', { error: err });
      return;
    }
    if (!pending || pending.length === 0) return;

    const deadRows = pending.filter((row) => row[3] >= maxDeliveries);
    const reclaimIds = pending.filter((row) => row[3] < maxDeliveries).map((row) => row[0]);

    for (const [id, , , deliveryCount] of deadRows) {
      await deadLetter(id, deliveryCount, lastErrors.get(id)).catch((err) =>
        logger.error(`failed to dead-letter event ${id} during stale-entry reclaim`, {
          eventId: id,
          error: err,
        }),
      );
    }

    if (reclaimIds.length === 0) return;
    let claimed: StreamEntries;
    try {
      claimed = (await redis.xclaim(
        STREAM_EVENTS_STREAM,
        groupName,
        consumerName,
        claimIdleMs,
        ...reclaimIds,
      )) as StreamEntries;
    } catch (err) {
      logger.error('XCLAIM failed during stale-entry reclaim pass', { error: err });
      return;
    }
    if (claimed.length > 0) {
      logger.warn(`reclaimed ${claimed.length} stale event(s) from the events consumer group`, {
        count: claimed.length,
        consumerName,
        claimIdleMs,
      });
    }
    for (const [id, fields] of claimed) dispatch(id, fields);
  }

  const done = (async () => {
    await redis.xgroup('CREATE', STREAM_EVENTS_STREAM, groupName, '$', 'MKSTREAM').catch((err) => {
      if (!String(err).includes('BUSYGROUP')) throw err; // group already exists — fine
    });

    let lastClaimAt = Date.now();
    let backpressureLoggedAt = 0;

    while (!stopped) {
      // Backpressure: if `onEvent` (via whatever downstream limiter it awaits — core's
      // ConcurrencyLimiter, notably) can't keep up, stop pulling MORE entries off the stream
      // until the ones already dispatched drain below the ceiling. Entries not yet read stay
      // safely in the stream rather than piling up as in-memory Promises in `inFlight` — see
      // `maxInFlight`'s own doc comment above for why this matters. Checked at the top of every
      // iteration (not just after a read) so a reclaim pass's own dispatches count too.
      while (!stopped && inFlight.size >= maxInFlight) {
        if (Date.now() - backpressureLoggedAt >= 5000) {
          logger.warn('event backlog at capacity, pausing new stream reads until it drains', {
            inFlight: inFlight.size,
            maxInFlight,
          });
          backpressureLoggedAt = Date.now();
        }
        await sleep(backpressurePollMs);
      }
      if (stopped) break;

      let reply: XReadGroupReply = null;
      try {
        reply = (await redis.xreadgroup(
          'GROUP',
          groupName,
          consumerName,
          'COUNT',
          count,
          'BLOCK',
          blockMs,
          'STREAMS',
          STREAM_EVENTS_STREAM,
          '>',
        )) as XReadGroupReply;
      } catch (err) {
        logger.error('XREADGROUP failed, backing off briefly before retrying', { error: err });
        await sleep(Math.min(blockMs, 1000));
      }

      if (reply) {
        for (const [, entries] of reply) {
          for (const [id, fields] of entries) dispatch(id, fields);
        }
      }

      if (Date.now() - lastClaimAt >= claimIntervalMs) {
        await reclaimStale();
        lastClaimAt = Date.now();
      }
    }

    // Stop requested — let whatever this loop already dispatched (from the last batch, or a
    // reclaim pass) finish being acked/dead-lettered before resolving, so a shutdown doesn't quit
    // the Redis connection out from under a handler that's still awaiting its XACK.
    await Promise.all(inFlight);
  })();

  return {
    done,
    stop: () => {
      stopped = true;
    },
  };
}
