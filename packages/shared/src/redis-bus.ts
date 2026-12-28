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
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { context, propagation, ROOT_CONTEXT } from '@opentelemetry/api';
import { Redis } from 'ioredis';
import { type EventParts, PartRun, type PartState } from './event-parts.js';
import { markChatterSeen } from './first-time-chatters.js';
import type { Logger } from './logger.js';
import {
  COMMANDS_CHANNEL,
  GUEST_EVENTS_STREAM,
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

const GUEST_EVENTS_KEEP_MS = 15 * 60_000;

/** Caps EVENTS_DLQ_STREAM's length the same way EVENTS_STREAM_MAXLEN caps the main stream (C3 in
 * the engineering review — the DLQ had no MAXLEN at all and grew forever). Smaller than the main
 * stream's cap: dead-lettered entries are, by definition, already a failure an operator needs to
 * go look at, so keeping a smaller bounded history here is about capping worst-case memory/disk,
 * not preserving long-term history — a real incident investigation should be pulling these out
 * (or alerting on DLQ depth, see docs/redis-streams-migration.md's Operational notes) well before
 * 10,000 dead-lettered entries pile up. */
export const EVENTS_DLQ_MAXLEN = 10_000;

/** Key prefix for consumeEventsGroup's per-(group, event) marker (C8 in the engineering
 * review). Scoped by groupName, not just event.id — core, ai, and overlays each run their own
 * consumer group over the SAME stream, and every group is supposed to see every event exactly
 * once independently (that's the whole point of Streams consumer groups fanning out to multiple
 * groups). A dedup key scoped only by event.id would incorrectly suppress the event for every
 * group after the first one to process it, breaking that fan-out entirely — scoping by
 * `${groupName}:${event.id}` keeps each group's "have I already handled this" tracking
 * independent, exactly mirroring how Redis itself tracks delivery/PEL state per group. */
export const EVENTS_DEDUP_KEY_PREFIX = 'streamtool:events:seen:';

/** Stable Redis Streams consumer identity for a service's own `consumeEventsGroup` call (C3 in
 * the engineering review). Consumer names used to be `${os.hostname()}-${process.pid}` — under
 * Docker/Kubernetes, `hostname` is the container ID, which changes on every container
 * recreation, and `process.pid` changes on every process restart even on a stable host/pod name.
 * Neither survives a deploy, and there was no `XGROUP DELCONSUMER` anywhere to reap the
 * abandoned entries — verified live: 39 registered consumers for a service hard-capped at 1
 * replica, one idle for 29 days, on a Redis instance configured `maxmemory-policy noeviction`
 * (so it refuses writes rather than evict once full, eventually taking the whole event bus down).
 *
 * Prefers an explicit env var override — e.g. a StatefulSet's stable pod ordinal, or an operator
 * pinning identity deliberately — so an install with a genuinely stable per-replica name can use
 * it exactly. Falls back to hostname alone (no pid): still not perfectly stable under Docker/k8s
 * (a recreated container still gets a new hostname), but at least survives a plain in-place
 * process restart, and `reapStaleConsumers` below cleans up whatever this can't prevent within
 * its stale window instead of accumulating forever.
 */
export function resolveEventsConsumerName(envVar: string): string {
  const override = process.env[envVar];
  return override && override.length > 0 ? override : os.hostname();
}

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
  /** `id`: for an event that may be published twice; readers skip the second one. */
  event: Omit<StreamEvent, 'id' | 'timestamp'> & { id?: string },
): Promise<void> {
  const full: StreamEvent = {
    ...event,
    id: event.id ?? crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  };
  // A guest streamer's events live in a stream of their own (see StreamEventChannel).
  const isGuest = full.channel?.kind === 'guest';
  if (!isGuest && (full.type === 'chat.message' || full.type === 'chat.command')) {
    (full.data as Record<string, unknown>).isFirstTimeChatter = await markChatterSeen(
      publisher,
      full.platform,
      full.source.userId,
    );
  }
  const payload = JSON.stringify(full);
  // M8 in the engineering review: without this, the producer's span (e.g. twitch's own
  // auto-instrumented HTTP/IRC handling) and the consumer's span (core's onEvent processing) are
  // disconnected traces — nothing links "this event came from that request" across the Redis hop,
  // making a slow/erroring event impossible to follow end-to-end in a trace backend. `propagation
  // .inject` writes the standard W3C `traceparent` (and `tracestate`, if a propagator sets one)
  // into a plain object carrier; stored as an extra stream field alongside `data` so it survives
  // JSON-agnostic — no need to thread it through StreamEvent's own shape or every downstream
  // consumer's type. No-op (empty carrier, nothing added) when OTel isn't enabled — see otel.ts's
  // header comment: `@opentelemetry/api`'s default propagator/context are no-op until initOtel()
  // registers a real SDK, so this costs nothing on an install that hasn't turned on OTEL_ENABLED.
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  const fields: string[] = ['data', payload];
  if (carrier.traceparent) fields.push('traceparent', carrier.traceparent);
  const stream = isGuest ? GUEST_EVENTS_STREAM : STREAM_EVENTS_STREAM;
  if (isGuest) {
    // Somebody else's viewers: kept for minutes only, and removed with the guest (core's guests.ts).
    const oldest = Date.now() - GUEST_EVENTS_KEEP_MS;
    await publisher.xadd(stream, 'MINID', oldest, '*', ...fields);
    return;
  }
  await publisher.xadd(stream, 'MAXLEN', '~', EVENTS_STREAM_MAXLEN, '*', ...fields);
}

/** Commands and events share one pub/sub connection cleanly via separate channel names. */
export function subscribeToCommands(
  subscriber: Redis,
  onCommand: (command: OutboundCommand) => void,
): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error('failed to subscribe to %s:', COMMANDS_CHANNEL, err);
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
// - An entry is acked when `onEvent` and every part it started have ended well, or were given up
//   into the dead-letter stream. Anything else is delivered again. What may run twice and what may
//   not is up to the handler, through `parts`: see section 4 of the doc.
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
  /** Stream to read. Default STREAM_EVENTS_STREAM; core's game effects also reads
   * GUEST_EVENTS_STREAM with a second loop. */
  stream?: string;
  /** Consumer group name — shared across every replica that should split the stream's entries
   * between them (each entry goes to exactly one group member). */
  groupName: string;
  /** This process's name within the group — must be unique per group member so Redis can track a
   * separate pending-entries list (PEL) per consumer. See callers for the hostname+pid pattern. */
  consumerName: string;
  /** Called once per stream entry, in delivery order per-batch but concurrently across a batch
   * (see module doc comment above). An error, thrown or in a part, means it is delivered again;
   * parts that ended are not repeated. Code outside a part runs on every delivery. */
  onEvent: (event: StreamEvent, parts: EventParts) => Promise<void>;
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
   * Default 10s: a failed event comes back 30 to 45 seconds after it failed, in time for an action's
   * age limit of a minute. */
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
  /** Passed through to `reapStaleConsumers` (see its own doc comment — C3 in the engineering
   * review). Default 24h. */
  staleConsumerMs?: number;
  /** How often (wall-clock) the stale-consumer reap pass runs — also runs once immediately at
   * startup, before the first XREADGROUP, so a service that never lives long enough to hit this
   * interval (a crash-loop, for instance) still gets a reap attempt in. Default 1h: reaping is
   * cheap (one XINFO CONSUMERS plus a DELCONSUMER per stale entry) so there's no cost pressure to
   * run it less often, but no benefit to running it as often as claimIntervalMs (30s) either —
   * consumer membership changes on deploy timescales, not per-batch. */
  reapIntervalMs?: number;
  /** How long (seconds) the per-(group, event) marker is kept: which parts of a failed event have
   * ended, and whether a delivery was cut off. Default 3600 (1h), longer than every delivery of one
   * event together. An entry left alone for longer counts as cut off, so its `once` parts are not
   * run. 0 = no marker: every delivery runs the whole handler, which must then be safe to repeat. */
  dedupTtlSeconds?: number;
  /** Pause after a failed XACK before the next one. Default 1000. */
  ackRetryMs?: number;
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

/** Replaces a marker only when it is still what we read ('' = none), so a process that stood still
 * cannot write over the one that took its entry. Ours already there: the client sent it twice. */
const REPLACE_MARKER = `
local now = redis.call('GET', KEYS[1]) or ''
if now == ARGV[2] then return 1 end
if now ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1`;

/**
 * Makes our slow entries idle since now, without counting as a delivery. Only those still ours: after
 * this process stood still, another one may have taken an entry over, and taking it back would make
 * that one forget how its own run of it ended.
 */
const KEEP_CLAIMED = `
for i = 3, #ARGV do
  local id = ARGV[i]
  if #redis.call('XPENDING', KEYS[1], ARGV[1], id, id, 1, ARGV[2]) > 0 then
    redis.call('XCLAIM', KEYS[1], ARGV[1], ARGV[2], 0, id, 'JUSTID')
  end
end`;

type StreamEntries = Array<[id: string, fields: string[]]>;
type XReadGroupReply = Array<[stream: string, entries: StreamEntries]> | null;
type XPendingRow = [id: string, consumer: string, idleMs: number, deliveryCount: number];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ConsumerInfo {
  name: string;
  pending: number;
  idleMs: number;
}

/** `XINFO CONSUMERS` replies as a flat alternating-field array per consumer (e.g. `['name',
 * 'foo', 'pending', 0, 'idle', 12345, 'inactive', 12300]`), not an object — parse out just the
 * three fields `reapStaleConsumers` needs. Defensive about unrecognized shapes (a Redis version
 * with different fields, or a mocked test double) rather than throwing: an unparseable row is
 * simply never a reap candidate. */
function parseXinfoConsumers(raw: unknown): ConsumerInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry): ConsumerInfo => {
    const fields = Array.isArray(entry) ? entry : [];
    const map = new Map<string, unknown>();
    for (let i = 0; i + 1 < fields.length; i += 2) {
      map.set(String(fields[i]), fields[i + 1]);
    }
    return {
      name: String(map.get('name') ?? ''),
      pending: Number(map.get('pending') ?? 0),
      idleMs: Number(map.get('idle') ?? 0),
    };
  });
}

export interface ReapStaleConsumersOptions {
  redis: Redis;
  groupName: string;
  stream?: string;
  /** A consumer with zero pending entries idle at least this long is removed via `XGROUP
   * DELCONSUMER`. Default 24h — see resolveEventsConsumerName's doc comment above for the full
   * C3 background. Comfortably longer than any planned restart/deploy cycle (so a normally-idle,
   * still-live consumer never trips it), while still eventually cleaning up whatever a container
   * recreation or crash left behind instead of accumulating forever. */
  staleMs?: number;
  logger?: Pick<Logger, 'info' | 'warn' | 'error'>;
}

/**
 * Removes consumer-group members that are idle (no activity) AND have nothing pending — i.e.
 * genuinely abandoned, not just a slow consumer mid-processing — via `XGROUP DELCONSUMER` (C3 in
 * the engineering review: consumer names that don't survive a deploy, and nothing anywhere ever
 * called DELCONSUMER, so the group's member list only ever grew). A consumer with pending entries
 * is deliberately left alone even past `staleMs`: `reclaimStale`'s XCLAIM path is what recovers
 * abandoned work, and deleting a consumer out from under still-pending entries would orphan them.
 * Returns the number of consumers reaped, for logging/testing.
 */
export async function reapStaleConsumers(options: ReapStaleConsumersOptions): Promise<number> {
  const {
    redis,
    groupName,
    stream = STREAM_EVENTS_STREAM,
    staleMs = 24 * 60 * 60 * 1000,
    logger,
  } = options;

  let raw: unknown;
  try {
    raw = await redis.xinfo('CONSUMERS', stream, groupName);
  } catch (err) {
    logger?.error('XINFO CONSUMERS failed during stale-consumer reap', { error: err, groupName });
    return 0;
  }

  const stale = parseXinfoConsumers(raw).filter((c) => c.pending === 0 && c.idleMs >= staleMs);
  let reaped = 0;
  for (const consumer of stale) {
    try {
      await redis.xgroup('DELCONSUMER', stream, groupName, consumer.name);
      reaped++;
    } catch (err) {
      logger?.error(`failed to DELCONSUMER ${consumer.name}`, {
        error: err,
        groupName,
        consumer: consumer.name,
      });
    }
  }
  if (reaped > 0) {
    logger?.info(`reaped ${reaped} stale consumer(s) from ${groupName}`, { groupName, reaped });
  }
  return reaped;
}

/**
 * Consumer-group read loop for STREAM_EVENTS_STREAM — the transport `core` uses in Phase 2 of
 * docs/redis-streams-migration.md instead of `subscribeToEvents`'s PUBLISH/SUBSCRIBE. See the
 * module comment above this function for the design decisions baked in here.
 */
export function consumeEventsGroup(options: ConsumeEventsGroupOptions): ConsumeEventsGroupHandle {
  const {
    redis,
    stream = STREAM_EVENTS_STREAM,
    groupName,
    consumerName,
    onEvent,
    logger,
    blockMs = 5000,
    count = 32,
    claimIdleMs = 30_000,
    claimIntervalMs = 10_000,
    claimBatchSize = 50,
    maxDeliveries = 5,
    dlqStream = EVENTS_DLQ_STREAM,
    maxInFlight = count * 4,
    backpressurePollMs = 50,
    staleConsumerMs = 24 * 60 * 60 * 1000,
    reapIntervalMs = 60 * 60 * 1000,
    dedupTtlSeconds = 3600,
    ackRetryMs = 1000,
  } = options;

  let stopped = false;
  const inFlight = new Set<Promise<void>>();
  // Entries being handled here, with when that began. They are kept from being claimed as abandoned.
  const running = new Map<string, number>();
  // What this process knows for sure, and only about markers it wrote itself (`by`):
  // how a run that failed here ended; newer than the marker when that could not be saved,
  const waiting = new Map<string, PartState>();
  // and which entries it got as their first delivery and has not started.
  const notStarted = new Set<string>();
  const self = randomUUID();
  const forget = (id: string) => {
    waiting.delete(id);
    notStarted.delete(id);
  };
  // Best-effort, in-memory, per-entry last error text — see module comment above for why this
  // can't be a durable/cross-pod source of truth.
  const lastErrors = new Map<string, string>();
  // Entries that are done (handled, skipped or dead-lettered) but whose XACK failed. They are
  // still pending in Redis, so the loop acks them later and never hands them out again.
  const unacked = new Set<string>();

  let nextAckAt = 0;

  /** XACK that never rejects: a Redis error here must not end the process. After a failed one the
   * next waits, together with all that are due by then: one try and one log line per pause. */
  async function ack(...ids: string[]): Promise<void> {
    if (!stopped && Date.now() < nextAckAt) {
      for (const id of ids) unacked.add(id);
      return;
    }
    try {
      await redis.xack(stream, groupName, ...ids);
      for (const id of ids) {
        unacked.delete(id);
        lastErrors.delete(id);
        forget(id);
      }
    } catch (err) {
      for (const id of ids) unacked.add(id);
      nextAckAt = Date.now() + ackRetryMs;
      logger.error('XACK failed, will retry', { eventIds: ids, groupName, error: err });
    }
  }

  const ackUnacked = async () => {
    if (unacked.size > 0) await ack(...unacked);
  };

  async function writeDeadLetter(
    id: string,
    deliveryCount: number,
    lastError: string,
    fields: string[],
  ) {
    await redis.xadd(
      dlqStream,
      'MAXLEN',
      '~',
      EVENTS_DLQ_MAXLEN,
      '*',
      'originalId',
      id,
      'deliveryCount',
      String(deliveryCount),
      'lastError',
      lastError,
      'group',
      groupName,
      ...fields,
    );
  }

  async function deadLetter(id: string, deliveryCount: number, lastError: string | undefined) {
    const range = await redis.xrange(stream, id, id);
    await writeDeadLetter(
      id,
      deliveryCount,
      lastError ?? '(unknown — reclaimed/dead-lettered by a different consumer or process restart)',
      range[0]?.[1] ?? [],
    );
    await ack(id);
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
      const res = (await redis.xpending(stream, groupName, 'IDLE', 0, id, id, 1)) as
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

  const markerKey = (event: StreamEvent) => `${EVENTS_DEDUP_KEY_PREFIX}${groupName}:${event.id}`;
  const marker = (id: string, isRunning: boolean, state?: PartState | null) =>
    JSON.stringify({ entry: id, by: self, running: isRunning, ...state });

  const replaceMarker = async (key: string, from: string, to: string): Promise<boolean> =>
    (await redis.eval(REPLACE_MARKER, 1, key, from, to, dedupTtlSeconds)) === 1;

  /**
   * Before handling: writes that this entry is being handled, and finds out how an earlier delivery
   * ended. 'skip' = done before; 'later' = Redis did not confirm it, or another process has the entry,
   * so nothing runs and it stays pending. The handler never starts without a confirmed marker, so an
   * entry that has none was never started. Every branch is in the second table of section 4 of the doc.
   */
  async function open(
    id: string,
    event: StreamEvent,
    late: boolean,
  ): Promise<'skip' | 'later' | { saved: PartState | null; written: string }> {
    if (dedupTtlSeconds <= 0) return { saved: null, written: '' };
    const key = markerKey(event);
    const start = (saved: PartState | null) => {
      forget(id);
      return { saved, written: marker(id, true, saved) };
    };
    try {
      if (!late) {
        notStarted.add(id);
        const written = await redis.set(key, marker(id, true), 'EX', dedupTtlSeconds, 'NX');
        if (written !== null) return start(null);
      }
      // Always read: memory never stands in for an answer that did not come.
      const raw = await redis.get(key);
      if (raw === '1') return 'skip'; // done, says the version before this one
      const found = raw ? JSON.parse(raw) : null;
      if (found && found.entry !== id) return 'skip'; // the same event, published twice
      const ours = found?.by === self;
      // Ours: the client sent our SET NX twice. Not ours: this process stood still meanwhile, and
      // another one took the entry over.
      if (!late) return ours ? start(null) : 'later';

      let saved: PartState | null = null;
      const known = ours || !found ? waiting.get(id) : undefined;
      if (known) {
        saved = known;
      } else if (found && !(ours && notStarted.has(id))) {
        saved = {
          done: found.done ?? [],
          dead: found.dead ?? {},
          interrupted: found.running || found.interrupted === true,
        };
      } else if (!found && Number.parseInt(id, 10) < Date.now() - dedupTtlSeconds * 500) {
        // Half a marker's life old: it may have had one. Half, as clocks differ and lives end early.
        saved = { done: [], dead: {}, interrupted: true };
      }
      const taken = await replaceMarker(key, raw ?? '', marker(id, true, saved));
      return taken ? start(saved) : 'later';
    } catch (err) {
      lastErrors.set(id, 'its marker could not be read or written');
      logger.error('event marker not available, trying again later', { eventId: id, error: err });
      return 'later';
    }
  }

  async function handleEntry(id: string, event: StreamEvent, late: boolean): Promise<void> {
    const before = await open(id, event, late);
    if (before === 'later') return;
    if (before === 'skip') {
      logger.info(`event ${id} already processed by ${groupName}, skipping redelivery`, {
        eventId: id,
        groupName,
      });
      await ack(id);
      return;
    }
    const run = new PartRun(before.saved, late, event.timestamp, (part, err, willRetry) =>
      logger.error(
        willRetry
          ? `event ${id}: ${part} failed, leaving unacked for retry`
          : `event ${id}: ${part} is given up, moving it to the dead-letter stream`,
        { eventId: id, groupName, part, error: err },
      ),
    );
    await run.handle((parts) => onEvent(event, parts));

    const { state, retry } = run;
    const dead = Object.entries(state.dead);
    if (dead.length > 0) {
      const lastError = dead.map(([part, error]) => `${part}: ${error}`).join('; ');
      const { raw: _raw, ...data } = event;
      try {
        await writeDeadLetter(id, (await deliveryCountFor(id)) ?? 1, lastError, [
          'data',
          JSON.stringify(data),
        ]);
        state.done.push(...Object.keys(state.dead));
        state.dead = {};
      } catch (err) {
        logger.error(`failed to dead-letter part of event ${id}`, { eventId: id, error: err });
        retry.push(lastError);
      }
    }
    if (retry.length === 0) {
      await ack(id);
      return;
    }

    lastErrors.set(id, retry.join('; '));
    const deliveryCount = await deliveryCountFor(id);
    if (deliveryCount !== undefined && deliveryCount >= maxDeliveries) {
      await deadLetter(id, deliveryCount, lastErrors.get(id)).catch((dlqErr) =>
        logger.error(`failed to dead-letter event ${id} after handler failure`, {
          eventId: id,
          error: dlqErr,
        }),
      );
      return;
    }
    // No XACK: reclaimStale's next pass delivers it again.
    if (dedupTtlSeconds <= 0) return;
    try {
      // Not ours any more: another process took over, and its marker counts.
      if (await replaceMarker(markerKey(event), before.written, marker(id, false, state))) {
        waiting.set(id, state);
      }
    } catch (err) {
      waiting.set(id, state);
      logger.error('event marker not saved', { eventId: id, error: err });
    }
  }

  /** Keeps slow handlers' entries ours: idle again from now, without counting as a delivery. */
  const renewMs = claimIdleMs / 4;
  const renewTimer = setInterval(() => {
    const slow = [...running].filter(([, since]) => Date.now() - since >= renewMs);
    if (slow.length === 0) return;
    redis
      .eval(KEEP_CLAIMED, 1, stream, groupName, consumerName, ...slow.map(([id]) => id))
      .catch((err) => logger.error('could not keep slow events claimed', { error: err }));
  }, renewMs);
  renewTimer.unref();

  function dispatch(id: string, fields: string[], late = false): void {
    const dataIdx = fields.indexOf('data');
    const raw = dataIdx === -1 ? undefined : fields[dataIdx + 1];
    if (raw === undefined) {
      logger.error(
        `stream entry ${id} missing its 'data' field, acking to avoid a stuck PEL entry`,
        {
          eventId: id,
        },
      );
      void ack(id);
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
      void ack(id);
      return;
    }
    // Second lock on the guest rule: even if a guest's event ends up in the normal stream, no
    // normal reader (alerts, points, goals, AI, counters) gets to see it.
    if (stream === STREAM_EVENTS_STREAM && event.channel?.kind === 'guest') {
      logger.warn(`dropped a guest channel event from the normal stream`, { eventId: event.id });
      void ack(id);
      return;
    }
    // M8: the other half of publishEvent's injection above — extract the producer's traceparent
    // (if one was sent) back into a real Context and run handleEntry inside it, so onEvent's own
    // spans (and whatever auto-instrumentation captures inside it) parent onto the producer's
    // trace instead of starting a disconnected one. Falls back to ROOT_CONTEXT (today's behavior)
    // when there's no traceparent field — an older producer, or OTel disabled entirely.
    const tpIdx = fields.indexOf('traceparent');
    const traceparent = tpIdx === -1 ? undefined : fields[tpIdx + 1];
    const parentContext = traceparent
      ? propagation.extract(ROOT_CONTEXT, { traceparent })
      : ROOT_CONTEXT;
    running.set(id, Date.now());
    const task = context
      .with(parentContext, () => handleEntry(id, event, late))
      .finally(() => {
        running.delete(id);
        inFlight.delete(task);
      });
    inFlight.add(task);
  }

  /** True when there may be more than this pass could take. */
  async function reclaimStale(): Promise<boolean> {
    let pending: XPendingRow[] | null;
    try {
      pending = (await redis.xpending(
        stream,
        groupName,
        'IDLE',
        claimIdleMs,
        '-',
        '+',
        claimBatchSize,
      )) as XPendingRow[] | null;
    } catch (err) {
      logger.error('XPENDING failed during stale-entry reclaim pass', { error: err });
      return false;
    }
    const more = (pending?.length ?? 0) >= claimBatchSize;
    // Another process had it since: what we remember of it is out of date.
    for (const [id, consumer] of pending ?? []) if (consumer !== consumerName) forget(id);
    const oldest = Date.now() - dedupTtlSeconds * 1000;
    for (const id of [...waiting.keys(), ...notStarted]) {
      if (Number.parseInt(id, 10) < oldest) forget(id);
    }
    // Of an entry that another process finished nothing comes back here.
    for (const id of lastErrors.keys()) {
      if (Number.parseInt(id, 10) < oldest) lastErrors.delete(id);
    }
    pending = pending?.filter(([id]) => !unacked.has(id) && !running.has(id)) ?? [];
    if (pending.length === 0) return false;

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

    if (reclaimIds.length === 0) return more;
    let claimed: StreamEntries;
    try {
      claimed = (await redis.xclaim(
        stream,
        groupName,
        consumerName,
        claimIdleMs,
        ...reclaimIds,
      )) as StreamEntries;
    } catch (err) {
      logger.error('XCLAIM failed during stale-entry reclaim pass', { error: err });
      return false;
    }
    if (claimed.length > 0) {
      logger.warn(`reclaimed ${claimed.length} stale event(s) from the events consumer group`, {
        count: claimed.length,
        consumerName,
        claimIdleMs,
      });
    }
    for (const [id, fields] of claimed) dispatch(id, fields, true);
    return more;
  }

  async function reapStale() {
    await reapStaleConsumers({
      redis,
      groupName,
      stream,
      staleMs: staleConsumerMs,
      logger,
    }).catch((err) => logger.error('stale-consumer reap pass failed', { error: err, groupName }));
  }

  const done = (async () => {
    await redis.xgroup('CREATE', stream, groupName, '$', 'MKSTREAM').catch((err) => {
      if (!String(err).includes('BUSYGROUP')) throw err; // group already exists — fine
    });

    // Once at startup — see reapIntervalMs's own doc comment for why this matters even for a
    // short-lived process that never reaches the periodic interval below.
    await reapStale();

    let lastClaimAt = Date.now();
    let lastReapAt = Date.now();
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
          stream,
          '>',
        )) as XReadGroupReply;
        // The read worked, so the connection is back.
        await ackUnacked();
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
        // After an outage many wait: then the next pass follows at once.
        lastClaimAt = (await reclaimStale()) ? 0 : Date.now();
      }

      if (Date.now() - lastReapAt >= reapIntervalMs) {
        await reapStale();
        lastReapAt = Date.now();
      }
    }

    // Stop requested — let whatever this loop already dispatched (from the last batch, or a
    // reclaim pass) finish being acked/dead-lettered before resolving, so a shutdown doesn't quit
    // the Redis connection out from under a handler that's still awaiting its XACK.
    await Promise.all(inFlight);
    // One last try. What is still pending after it is delivered to the next consumer, which gives
    // up the parts that must not run twice.
    await ackUnacked();
  })().finally(() => clearInterval(renewTimer));

  return {
    done,
    stop: () => {
      stopped = true;
    },
  };
}
