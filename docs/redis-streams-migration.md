# Migrating `streamtool:events` off Redis pub/sub to Redis Streams

Status: **complete** — Phases 0 through 3 below have all shipped. `streamtool:events` is
Streams-only now: every consumer (core, overlays, ai, tts's chat-TTS) reads
`streamtool:events:stream` via its own dedicated Streams consumer group (`consumeEventsGroup` in
`packages/shared/src/redis-bus.ts`), and the `streamtool:events` pub/sub channel /
`subscribeToEvents` reader described throughout this document no longer exist in the codebase.
The rest of this document is kept as-written for historical context (the reasoning behind each
phase's design choices still applies to the code as it exists today) — treat any present-tense
"nothing reads this yet" / "not yet implemented" language below as describing the state at the
time each phase was written, not the current state.

## 1. Current topology

Channel names and their contracts live in
[`packages/shared/src/types.ts:122-128`](../packages/shared/src/types.ts):

```ts
export const STREAM_EVENTS_CHANNEL = 'streamtool:events';
export const COMMANDS_CHANNEL = 'streamtool:commands';
export const TTS_QUEUE_CHANNEL = 'streamtool:tts:queue';
```

Plus one channel defined locally rather than in `@streamtool/shared`:
`ACTIONS_CHANGED_CHANNEL = 'streamtool:core:actions-changed'` in
[`packages/core/src/redis.ts:58`](../packages/core/src/redis.ts).

All four are plain `ioredis` `PUBLISH` / `SUBSCRIBE`, fire-and-forget, no
persistence, no consumer groups, no acks.

### The wrapper is duplicated seven times

The review's separate "multiple Redis pub/sub wrappers duplicated" finding
is real and directly relevant to this migration, because it's the reason a
Streams migration touches more than one file. Each service package has its
own copy of `createRedisClients` / `publishEvent` / `subscribeToEvents` /
`publishCommand` / `subscribeToCommands`, independently reimplemented:

| File | Lines | What it duplicates |
|---|---|---|
| `packages/core/src/redis.ts` | 93 | full set + `ACTIONS_CHANGED_CHANNEL` + `tryAcquireCooldown` |
| `packages/ai/src/redis.ts` | 68 | full set |
| `packages/overlays/src/redis.ts` | 49 | events + commands subscribe only (no publish) |
| `packages/tts/src/redis.ts` | 40 | commands + `TTS_QUEUE_CHANNEL` publish |
| `packages/integrations/src/redis.ts` | 15 | `createRedisClients` only |
| `packages/twitch/src/redis.ts` | 15 | `createRedisClients` only |
| `packages/tiktok/src/redis.ts` | 8 | `createRedisClients` only |

`packages/tts/src/redis.ts:1-4` says the quiet part out loud: *"Mirrors
`packages/core/src/redis.ts`'s helpers, duplicated locally since core isn't
a dependency of this service."* That's the actual constraint any wrapper
consolidation (and, by extension, a Streams migration) has to work around —
there's no shared runtime package all six consumer services already depend
on that owns Redis I/O. `@streamtool/shared` currently only owns the channel
*name* constants and the `StreamEvent`/`OutboundCommand` *types*, not the
Redis client code itself.

### Who publishes / subscribes to `streamtool:events`

This is the highest-value channel: every donation, follow, sub, cheer,
chat command trigger, loyalty award, and TTS trigger flows through it
before any business logic runs.

**Publishers** — every platform connector and integration receiver calls
`publishEvent`/`deps.publish` after normalizing a provider payload into a
`StreamEvent`:
- `packages/twitch/src/eventsub.ts`, `packages/twitch/src/chat.ts` — Twitch EventSub notifications and chat messages
- `packages/youtube/src/poller.ts`, `packages/youtube/src/connector.ts` — YouTube Live Chat polling
- `packages/integrations/src/integrations/*.ts` — kofi, patreon, throne, streamelements webhook receivers (see R5 fix in this same branch), plus discord/obs/osc/midi/pulsoid/vtubestudio/websocket-client
- `packages/tts/src/chat-tts.ts` — synthesized-speech-triggered follow-up events

**Subscriber** — there is exactly one: `packages/core/src/index.ts:41-52`,
via `subscribeToEvents(subscriber, ...)`. On every message it:
1. `broadcastEvent(event)` — pushes to the dashboard's live WS feed (`ws.ts`)
2. Runs `eventLimiter.run(...)` (`ConcurrencyLimiter`, `concurrency.ts`, capped by `CORE_MAX_CONCURRENT_EVENTS`, default 32) which loads enabled event→action bindings (`repo.loadEnabledEventActions`) and calls `handleInboundEvent` (`executor.ts`) — this is where trigger matching, cooldowns, loyalty point awards, and downstream `OutboundCommand`s (chat replies, TTS, OBS, etc.) all originate.

Every triggered action, loyalty award, and scheduled trigger in the product
runs inside that one subscriber. That fact is already load-bearing
elsewhere in the repo — it isn't just a core-specific guard, it's a
chart-wide one. `helm/streamtool/templates/_helpers.tpl`'s
`streamtool.guardSingleReplica` helper fails the render for *any* service
whose `replicaCount`/`maxReplicas` is raised above 1, with the comment:
*"Every service in this chart except dashboard subscribes to the shared
Redis pub/sub fan-out (PUBLISH/PSUBSCRIBE, no consumer groups) ... running a
second replica means every message/event is processed twice, not
load-balanced."* `values.yaml:117-171` pins every one of `core`, `ai`,
`overlays`, `twitch`, `youtube`, `tiktok`, `integrations`, and `tts` to
`replicaCount: 1` because of it. `core-hpa.yaml:1-11` layers a second,
core-specific guard on top of that (HPA-scoped, since core is the one
service with autoscaling wired up at all), with the comment:

> "core dispatches triggers/actions off a Redis PUBLISH/PSUBSCRIBE fan-out
> with no consumer groups... Running more than one core pod means every
> triggered action, loyalty award, and scheduled trigger fires once per
> pod — silently, with no error."

And `helm/streamtool/values.yaml:178-187` echoes it: *"DO NOT raise this
above 1 until core moves to Redis Streams with consumer groups."* The same
guard exists for `tts` (`values.yaml:188-199`, `tts-hpa.yaml`) against
`streamtool:commands`, for the same reason (broadcast delivery, no
partitioning). This design doc is the plan those comments are pointing at.

### What concretely breaks today

Because `PUBLISH` only delivers to connections that are subscribed *at the
moment of publish*:

1. **Lost events on restart/deploy.** If `core` is redeploying (rolling
   update, crash, OOM) when a donation webhook fires, `publishEvent` still
   returns successfully (Redis has no subscribers to complain to) and the
   event is gone. No retry, no dead-letter, no log on the publishing side —
   the webhook receiver already responded `200 OK` to the provider before
   core would ever see the message.
2. **No replay.** There is no way to answer "what events did core miss
   between 14:02 and 14:05 during last night's deploy?" — nothing persists
   the stream of events; `raw` payloads only exist inside individual
   provider webhook logs if those are even retained.
3. **No backpressure signal beyond the in-process limiter.** `core`'s
   `ConcurrencyLimiter` caps *concurrent* processing but pub/sub delivery
   itself has no queue depth core (or an operator) can observe — messages
   that arrive while core is CPU-bound are simply handed to Node's event
   loop and processed whenever, with `EVENT_BACKLOG_WARN_THRESHOLD` (200)
   as the only visibility, and that counter resets to zero on restart along
   with the backlog it was tracking.
4. **Structurally blocks horizontal scaling.** Not a Streams-specific
   problem, but the reason consumer groups are the target: pub/sub fans out
   to *every* subscriber, so a second `core` replica wouldn't share the
   work, it would duplicate it. That's precisely what the Helm guard above
   exists to prevent.

## 2. Target: Redis Streams + consumer group for `streamtool:events`

Scope this migration to `streamtool:events` only. Leave `streamtool:commands`,
`streamtool:tts:queue`, and `streamtool:core:actions-changed` on pub/sub for
now — commands/tts-queue are intentionally broadcast-to-all-replicas today
(every connector needs every command addressed to it; the queue channel is
a lossy live-view, not state), and `actions-changed` is a cache-invalidation
ping where losing one message is harmless (the next write re-publishes).
Migrating all four in one pass is exactly the scope this document is
explicitly avoiding.

### Why Streams + a consumer group specifically

- `XADD` persists every entry to the stream (bounded via `MAXLEN ~`), so a
  restarting `core` picks up where it left off instead of silently missing
  whatever was published while it was down.
- `XREADGROUP` + `XACK` give at-least-once delivery: an entry stays
  "pending" for a consumer until acknowledged, and `XCLAIM`/`XAUTOCLAIM`
  lets a second replica (or the same replica after a crash-restart) take
  over unacknowledged entries after a timeout.
- A consumer group is what actually unblocks the `core-hpa.yaml` guard —
  multiple `core` pods can join the same group and Redis partitions
  delivery across them (each entry goes to exactly one group member),
  instead of every pod getting every entry as pub/sub does today.

### Phased plan

**Phase 0 — prerequisite: stop duplicating the wrapper.**
Before touching the transport, move `createRedisClients` /
`publishEvent` / `subscribeToEvents` out of `packages/core/src/redis.ts`
and the six other copies into `@streamtool/shared` (which already owns the
channel constants and `StreamEvent` type these functions operate on, per
`packages/shared/src/types.ts`). This is the separate "duplicated pub/sub
wrappers" finding, but doing it first means the Streams migration in Phase
2 is a one-file change instead of an eight-file one, and every consumer
picks up the new transport by bumping a dependency rather than a
hand-edited call site.

**Phase 1 — dual-write, no behavior change.**
Add `XADD streamtool:events:stream * ...` alongside the existing `PUBLISH`
in the shared `publishEvent` helper, using the same `StreamEvent` JSON
serialization already in place. `core` keeps consuming via `SUBSCRIBE` as
today. This validates that every current publisher (twitch, youtube,
integrations, tts) round-trips cleanly through `XADD` — including payload
size limits and encoding — with zero risk to the live pub/sub path, and
lets you build the stream-side tooling (inspecting `XLEN`, `XRANGE`,
consumer lag) against real traffic before anything depends on it.

**Phase 2 — switch `core`'s consumer, keep the pub/sub write for other
subscribers.**
Change `packages/core/src/index.ts`'s `subscribeToEvents` call to a
`XREADGROUP GROUP core-consumers <consumer-id> ... COUNT ... BLOCK ...`
loop against `streamtool:events:stream`, with `XACK` after
`handleInboundEvent` resolves (success or handled failure — see error
handling below) and periodic `XAUTOCLAIM` to reclaim entries whose
consumer died mid-processing. Keep the `PUBLISH` write in Phase 1's dual-
write for now, since `packages/overlays/src/redis.ts`'s `subscribeToEvents`
(dashboard overlay live-feed) doesn't need durability — it's a live view,
losing an entry there while overlays reconnects is fine, and moving it too
just enlarges this phase's blast radius for no durability benefit.

Concretely, `subscribeToEvents(subscriber, onEvent)` in the shared wrapper
becomes something like:

```ts
export async function consumeEventsGroup(
  redis: Redis,
  groupName: string,
  consumerName: string,
  onEvent: (event: StreamEvent) => Promise<void>,
): Promise<never> {
  await redis.xgroup('CREATE', STREAM_EVENTS_STREAM, groupName, '$', 'MKSTREAM').catch((err) => {
    if (!String(err).includes('BUSYGROUP')) throw err; // group already exists — fine
  });
  for (;;) {
    const res = await redis.xreadgroup(
      'GROUP', groupName, consumerName,
      'BLOCK', 5000, 'COUNT', 32,
      'STREAMS', STREAM_EVENTS_STREAM, '>',
    );
    for (const [, entries] of res ?? []) {
      for (const [id, fields] of entries) {
        const event = JSON.parse(fields[1]) as StreamEvent; // fields: ['data', json]
        try {
          await onEvent(event);
        } catch (err) {
          console.error(`[core] event ${id} handler failed, leaving unacked for retry:`, err);
          continue; // do not XACK — XAUTOCLAIM will redeliver after the idle timeout
        }
        await redis.xack(STREAM_EVENTS_STREAM, groupName, id);
      }
    }
  }
}
```

This needs an explicit decision on retry semantics `handleInboundEvent`
doesn't have to make today: what happens when an entry keeps failing (e.g.
a malformed event, or a downstream DB outage)? Recommend a max-delivery-
count check via `XPENDING`'s delivery counter, moving anything past N
redeliveries to a `streamtool:events:dlq` stream rather than retrying
forever and head-of-line-blocking the consumer group.

**Phase 3 — drop the pub/sub write, lift the HPA guard.** ✅ Done, with one deviation noted below.
Once Phase 2 has run in production long enough to trust it (recommend at
least one full deploy cycle with zero missed-event incidents), migrate
`packages/overlays/src/redis.ts`'s live-feed subscriber to also read the
stream (it can use `XREAD` without a consumer group — it wants every entry
broadcast to every connected dashboard client, which is pub/sub's actual
semantics, just replayable from an offset on reconnect instead of losing
whatever happened while the WS was down). Remove the `PUBLISH` call from
`publishEvent`. At this point `hpa.core.maxReplicas` in
`helm/streamtool/values.yaml` and the `fail` guard in `core-hpa.yaml` can
be relaxed — each `core` pod registers as its own consumer name within the
`core-consumers` group, and Redis Streams partitions delivery across them.

**What actually shipped, and the one deviation from the plan above:**
`overlays` (and `ai`, and `tts`'s chat-TTS, which the plan above didn't call
out by name but were in the same boat) each got their own dedicated
`consumeEventsGroup`-backed consumer group (`overlays-consumers`,
`ai-consumers`, `tts-chat-consumers`) rather than `overlays` specifically
using a groupless `XREAD` — simpler to keep every consumer on the exact
same durable, redeliverable, dead-letterable path `consumeEventsGroup`
already provides, rather than maintaining two different stream-consumption
strategies (a full consumer group for core, a bare `XREAD` for everyone
else) for a durability property (per-consumer PEL/redelivery) that costs
nothing extra to give overlays/ai/tts too. `publishEvent`'s `PUBLISH` call
is gone, per plan.
**Deliberately NOT done as part of this pass:** `hpa.core.maxReplicas`'s
guard in `helm/streamtool/values.yaml`/`core-hpa.yaml` is left in place.
Streams consumer groups do solve the specific problem that guard exists
for (duplicate action/trigger dispatch across replicas), but relaxing a
production safety rail is a separate decision from finishing the transport
migration — flip it in its own change once someone's deliberately decided
to run `core` at more than one replica, not as a side effect of this one.

**Out of scope for this document, left as-is:** `streamtool:commands` (used
by six subscribers that all intentionally want every command addressed to
their `target`, and `tts`'s HPA guard covers the same broadcast-semantics
problem — worth its own design pass once `streamtool:events` has proven the
pattern in production), `streamtool:tts:queue` (lossy live-view, fine as
pub/sub), `streamtool:core:actions-changed` (cache-invalidation ping,
losing one message is self-healing).

## 3. Operational notes for whoever picks this up

- `XADD ... MAXLEN ~ <n>` — pick `n` based on worst-case core downtime you
  want to tolerate without dropping history, not on steady-state volume;
  approximate trimming (`~`) keeps this cheap.
- Redis persistence (AOF/RDB) still matters here — a stream is only as
  durable as the Redis instance it lives on, and **today it isn't very**:
  `helm/streamtool/templates/redis-statefulset.yaml` runs stock
  `redis:7-alpine` with no `--appendonly`/`--save` args at all — the PVC
  (`redis-pvc.yaml`) persists whatever's on disk at container-stop time via
  RDB's default snapshot behavior, but there's no AOF, so a Redis pod crash
  can still lose recent `XADD`s that never made it into a snapshot. Turning
  on `appendonly yes` (with `appendfsync everysec` as the usual
  durability/throughput tradeoff) is a prerequisite for Streams to actually
  deliver on "no lost events across a Redis restart," not just a `core`
  restart — call this out explicitly in whichever phase's PR touches
  `redis-statefulset.yaml`.
- `XPENDING streamtool:events:stream core-consumers` is the health check to
  wire into monitoring — nonzero-and-growing pending count with old
  `idle` times is exactly the "core fell behind or died mid-batch" signal
  that today's `EVENT_BACKLOG_WARN_THRESHOLD` log line only approximates.
- There's also a `events` table defined in `packages/db/src/schema.ts`
  (`platform`/`type`/`sourceUserId`/`data`/`createdAt`) that reads like it
  was meant to be a durable event log. It's no longer schema-only: a
  separate PR (DB6, already merged) wired up `packages/core/src/repo.ts`'s
  `db.insert(events).values(row)`, so `core` now writes every inbound event
  there too. Still worth flagging as an orthogonal concern from the Streams
  work in this document — Streams solves *delivery* durability for `core`'s
  processing pipeline; the populated `events` table solves *after-the-fact*
  audit/replay, which Streams' bounded `MAXLEN` trimming explicitly does not
  provide long-term.
