# Migrating `streamtool:events` off Redis pub/sub to Redis Streams

Status: **complete** — Phases 0 through 3 below have all shipped. Events are Streams-only: every
consumer reads `streamtool:events:stream` via its own dedicated Streams consumer group
(`consumeEventsGroup` in `packages/shared/src/redis-bus.ts`), and the `streamtool:events` pub/sub
channel / `subscribeToEvents` reader described in sections 1 and 2 no longer exist in the codebase.

| Consumer group | Service | For |
|---|---|---|
| `core-consumers` | core | triggers, actions, points, logs |
| `overlays-consumers` | overlays | alerts and other live overlays, shoutouts, tip cup |
| `overlays-support` | overlays | goals and the subathon clock |
| `ai-consumers` | ai | personas, moderation-assist |
| `tts-chat-consumers` | tts | chat read aloud |
| `integrations-consumers` | integrations | go-live posts, Discord mirror |
| `integrations-lights` | integrations | room lights, only while Home Assistant is on |

Events of guest streamers' channels go to a stream of their own, `streamtool:guest-events:stream`, read
only by core (`core-guest-consumers`).

Not done, on purpose: `core` is still limited to one replica, and `streamtool:commands`,
`streamtool:tts:queue` and `streamtool:core:actions-changed` are still pub/sub (see Phase 3).

Sections 1 and 2 are kept as they were written before the migration, for the reasoning behind it: their
present tense, file names, line numbers and code sketch describe the code of that time. Sections 3 and 4
describe the code as it is.

## 1. Topology before the migration

Channel names and their contracts live in
[`packages/shared/src/types.ts:122-128`](../../packages/shared/src/types.ts):

```ts
export const STREAM_EVENTS_CHANNEL = 'streamtool:events';
export const COMMANDS_CHANNEL = 'streamtool:commands';
export const TTS_QUEUE_CHANNEL = 'streamtool:tts:queue';
```

Plus one channel defined locally rather than in `@streamtool/shared`:
`ACTIONS_CHANGED_CHANNEL = 'streamtool:core:actions-changed'` in
[`packages/core/src/redis.ts:58`](../../packages/core/src/redis.ts).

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

### What concretely broke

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

## 3. Operational notes

- `XADD ... MAXLEN ~ 50000` for events, `~ 10000` for the dead-letter stream (`EVENTS_STREAM_MAXLEN` and
  `EVENTS_DLQ_MAXLEN` in `redis-bus.ts`). The number is based on the worst-case downtime to tolerate
  without dropping history, not on steady-state volume; approximate trimming (`~`) keeps this cheap.
- Redis persistence matters here — a stream is only as durable as the Redis instance it lives on. Both
  `docker-compose.yml` and `helm/streamtool/templates/redis-statefulset.yaml` run Redis with
  `--appendonly yes --appendfsync everysec`, so a crash loses about the last second at most. They also set
  a memory cap with `noeviction`: a full Redis refuses writes instead of dropping events that wait. With
  your own Redis (`redis.externalUrl`), set the same.
- `core` reads the dead-letter stream's length and every group's lag and pending count every 30 seconds
  (`CORE_EVENT_STREAM_METRICS_INTERVAL_MS`) and exports them as metrics, with alerting rules in
  [`alerts.prometheus.yml`](../operate/alerts.prometheus.yml). Without metrics, look by hand:
  `XINFO GROUPS streamtool:events:stream`, `XPENDING streamtool:events:stream core-consumers` and
  `XREVRANGE streamtool:events:dlq + - COUNT 20`. A pending count that keeps growing with old `idle` times
  means that group fell behind or died mid-batch.
- Every reader's block time, batch size, claim times and delivery limit can be set per service, see
  "Event stream tuning" in the wiki's Environment Variables page.
- A consumer that has nothing pending and was idle for 24 hours is removed from its group.
- The `events` table in Postgres is something else: an opt-in log (Settings page, off by default) of
  selected event types such as follows, subs, raids and donations, without chat lines, kept 14 days unless
  set otherwise. Streams solves *delivery* durability for the processing pipeline; the `events` table is
  for looking back, which Streams' bounded `MAXLEN` trimming does not provide long-term.

## 4. When a handler fails

**The rule.** A failed event is tried again, but a part of it that may already have been seen, posted,
paid or switched is never run twice. That part goes to the dead-letter stream instead, with a log
line. Nothing is dropped without one of the two, except late chat lines, which are only counted.

**Being handled, or done.** The consumer group already knows: an entry is pending until it is acked,
and `XCLAIM` with a minimum idle time gives it to one consumer only. So *acked* means done and
*pending* means being handled, and an ordinary event costs no extra Redis call.

- While a handler runs, its entry's idle time is reset (`XCLAIM ... JUSTID`, only for handlers slower
  than a quarter of `claimIdleMs`), so a slow handler keeps its event and nobody else claims it. A
  script does it, and only for entries that are still this consumer's: a process that stood still does
  not take one back from the consumer that has it by now.
- An entry that did go idle was left by a process that died, or by a handler that failed. The marker
  (`streamtool:events:seen:<group>:<event id>`, 1 hour) tells which:

| Marker on redelivery | Meaning | What happens |
|---|---|---|
| `running: false` | the handler failed; `done` lists the finished parts | the other parts run |
| `running: true` | the process died | `safe` parts run; `once` parts are given up |
| `interrupted: true` | it died in an earlier delivery | the same, until the event is acked |
| none | nobody started it: a handler never starts before its marker is written | handled normally |
| none, and the event is older than half a marker's life (30 minutes) | unknown | as after a crash |
| `"1"` | done, written by a version before this one | ack |
| another entry's id | the same event was published twice | ack |
| Redis cannot be read or written | unknown | nothing runs; the next pass looks again |

- After `maxDeliveries` the event goes to `streamtool:events:dlq`, with the group and the last error.

**Every branch.** Can a `once` part that has begun run again? Can an event nobody started be given up?
The marker says who wrote it (`by`). A process trusts its memory only about its own marker, and a late
delivery always reads the marker first. It then replaces it only if it is still the one it read.

| Where | What happens | Begun part runs again? | Unstarted event given up? |
|---|---|---|---|
| New entry, marker confirmed | runs | no | no |
| New entry, no answer (written or not) | nothing runs; the next pass of this process knows it was not started | no | yes, when the marker was written and another process picks it up |
| New entry, marker is its own | the client sent it twice: runs | no | no |
| New entry, marker of another process | this one stood still and lost the entry: nothing runs | no | no |
| New or late, marker of another entry | the same event published twice: acked | no | no |
| New or late, marker cannot be read | nothing runs, nothing is remembered from it | no | no |
| Late, no marker | nobody started it: runs | only in the rollout that brings this version: the one before it runs an event even when its `SET NX` failed, so with a Redis fault at that moment a part can run twice | no |
| Late, no marker, older than half a marker's life | taken as cut off | no | yes, unknown |
| Late, own marker, failed here | runs on from memory, which is newer | no | no |
| Late, `running: false` of another process | runs on from the marker | no | no |
| Late, `running: true` or `interrupted` | `once` parts are given up | no | yes, if it died between its marker and the part |
| Late, new marker written but not confirmed | nothing runs; the next pass takes it as cut off, unless it failed here before | no | yes |
| Late, marker changed since it was read | another process has it: nothing runs | no | no |
| A part failed before `begin` | saved; if that fails, kept in memory | no | no |
| A part failed after `begin` | dead letter; if that fails, kept and written on the next delivery | no | no |
| Saving, but another process took over | its marker stays, the memory is dropped | no | no |
| All ended, ack fails | acked later; if the process dies first, taken as cut off | no | a finished part is reported too |
| Five deliveries, whatever the reason | dead letter | no | yes, with the reason |

"Given up" means the dead-letter stream. Chat lines are the exception: one that comes late, or is dropped
under overload, is not stored or mirrored, and a log line says once a minute how many. With `dedupTtlSeconds: 0` there is no
marker, and the whole handler runs each time (support tracker).

**Parts.** `onEvent(event, parts)`:

- `parts.safe(name, fn)`: may run again. Retried until it succeeds.
- `parts.once(name, fn)`: `fn` gets `begin`, which it calls right before the first thing that must not
  happen twice. An error before `begin` is retried. An error after it, or a process that died, gives
  the part up: dead-letter stream, log line, never again.
- Each part ends by itself. A failure in one does not stop or repeat the others.
- Code outside a part runs on every delivery, so it only reads.
- A part can have an age limit, and a reason not to start any more. Both count on later deliveries only:
  an event that waited for a stopped service is still handled.

**Late events.** On a later delivery newer events may have been handled already. `event-order.ts`
compares with the database, so also after a restart: an online or offline that a newer one followed, an
old category, a command whose message was removed do not take effect any more. What a platform
reported last, and when, is in the variables `stream_state:<platform>` and `current_game:<platform>`;
`current_game` is the newest of all. Online and offline are handled one after the other. An ad break that
is over is still stored, so that `ad.end` is told (up to 10 minutes later) and the ad scene is left; only its
chat line and the actions of `ad.begin` are left out. A late ban,
`/clear` or `viewer.leave` only touches what is older than itself. Panic mode counts events by their own
time.

**The handlers.** "Outside" = visible outside the database: chat, overlays, Twitch, Home Assistant.

| Handler (group) | What can fail | Outside effects by then | Second run | Part |
|---|---|---|---|---|
| core: dashboard feed, chat line count | nothing (memory) | feed line | not wanted | first delivery only |
| core: first-chatter reset | database, Redis | none | safe; done before the session opens, which would hide it | `safe` |
| core: stream session | database | none | safe (one open session per platform); given up when overtaken | `safe` |
| core: `current_game` | database | none | safe; given up when overtaken | `safe` |
| core: presence | database | none | safe (upserts) | `safe` |
| core: storing chat lines (log, presence, highlight list) | database | none | not wanted | no part: next to the reader, one at a time and bounded; the oldest are dropped under overload, a late one is not stored |
| core: event log rows | database | none | would add a second row | `once`, begins at the buffer; a failed batch is written later, but looked up first if its answer was lost |
| core: chat removals (highlight, Q&A) | database, Redis | overlay hides | safe | `safe` |
| core: first message event | Redis | a new event | safe: its id is derived from the message's, so readers skip a second one | `safe`, 60 s |
| core: game effects, own and guest stream | database, Redis | refunds, chat | safe: unique payment reference, one answer per event; keeps its own retry list, which lasts longer than ours | `safe` |
| core: raid cancelled, VIP removed | database, Twitch read | none | safe (conditional updates) | `safe` |
| core: ad break | database | chat line | safe until the break is stored, which also hides a repeat | `once`, begins after the insert; stored however late |
| core: VIP for channel points | database, Twitch | VIP, redemption, chat | safe until the VIP is stored; its own tick settles the rest | `once`, begins after the insert |
| core: panic detection | database, Redis | alerts and TTS off, Shield Mode | safe until panic mode starts | `once`, begins there; no age limit for counting and listing, but it only starts by itself for a wave of the last 2 minutes; see "Panic detection under load" |
| core: each matching action | any step | anything | not safe half way | `once` per action, begins at its first step; 60 s, or 10 minutes for support |
| core: an action with a queue | database | none | safe; looks for its own row first | the same part; it runs from the queue later |
| overlays: broadcast (alerts) | nothing (memory) | alert | not safe | `once` |
| overlays: shoutout | database | none (its queue shows it) | safe: one card per channel in 10 minutes | `safe`, 60 s, or 10 minutes for a raid |
| overlays: tip cup | database | none | safe: unique key in `counted_events` | `safe` |
| overlays: support tracker (own group) | database | none | safe: unique key in `support_events`; keeps `dedupTtlSeconds: 0` and 100 tries | whole handler |
| ai: personas | database, model | chat, TTS | not safe | `once`, begins after the personas are read; 60 s |
| tts: chat line | database | speech | pointless a minute later | `once` |
| integrations: Discord mirror | database | none (its queue sends) | safe: unique event id | `safe`; a chat line is not tried again, so a removed one is never sent |
| integrations: go-live posts | database | none (its tick posts) | safe: one transaction per event | `safe` |
| integrations: room lights | Home Assistant | lights | not safe | `once` |

**Actions.** An action does not start while the database is away, so an outage delays it instead of
breaking it half way. When only its history cannot be written, it runs without. A retried one is not
started any more when the event is too old, and the run history shows it as `skipped`, with the reason:

- 60 seconds for chat commands, replies, greetings and scene changes (`CORE_ACTION_MAX_AGE_MS`), and for
  shoutouts to friends (`OVERLAYS_SHOUTOUT_MAX_AGE_MS`) and AI replies (`AI_REPLY_MAX_AGE_MS`).
- 10 minutes for what somebody paid or acted for: subs, gift subs, bits, tips, superchats, gifts, channel
  point redemptions and raids (`CORE_SUPPORT_MAX_AGE_MS`).

The cooldown remembers which event took it, so the retry is not stopped by its own cooldown.
An action that throws after its first step shows as `failed` in the run history; one cut off by a
crash as `interrupted`. The history write is repeated when the database is back. To find an event's own
run, a private row keeps the event's id (random, not the viewer's).

**Panic detection under load.** A chat line only counts, in one trip to Valkey. Who is a
stranger is asked in Postgres for a whole window at once, one look at a time, and only when a window
has reached the threshold or panic mode is on. The event that starts such a look waits for it and is
retried when it fails; the events that join it are acked, because they are in the window already. A
look rests four times as long as it took (at most half a second), so a slow database delays the list,
not chat. `seen_viewers` is written in batches the same way: follows, supporters, subs, VIPs and mods
wait for their row, a plain chat line does not, and the viewer's next line writes one that was lost.
A late event is looked at in the window of its own time, so it never adds to a wave of this moment. The
10 minutes for support are for actions only: they do not reach follows and plain chat lines, and somebody
who paid is never counted as a stranger. Panic mode only starts by itself when the newest account of the wave
came at most 2 minutes ago: a retried wave still starts it, one that waited for a stopped core
does not.
The load test is `packages/core/test/panic-load.integration.test.ts` (`CORE_LOAD_TEST=1`).

**At most once on purpose.** Actions after their first step, alerts, AI replies, chat TTS, room lights,
the start of panic mode, chat and event log rows. Also: guards that run on every chat line (automod,
link guard) start without the database check, to keep chat fast, so an outage sends them to the
dead-letter stream. A step that *reports* a failure (`ok: false`) is an answer, not a crash: it is
in the run history as before, and not dead-lettered.

**Limits.**

- A retry comes 30 to 45 seconds after the failure (`claimIdleMs`, `claimIntervalMs`, and up to `blockMs`).
  So a chat command gets one second chance within its minute, and everything else five deliveries, about
  three minutes. When many events wait, passes follow each other at once.
- After a hard crash a part that had just finished can be in the dead-letter stream too: the ack waits
  for the blocking read, up to `blockMs`.
- If Valkey itself crashes and comes back from an older snapshot, it has forgotten the newest acks and
  markers, and those events run again.
- During a rollout with the version before this one, that version can still skip a failed event.
- Two event triggers on one action would share the part name `action:<id>`, so only the first would run.
  The trigger route keeps one per action, so it does not happen normally.
- On shutdown core stores waiting chat lines for up to 2 seconds, then gives up the rest, so that the last
  flush gets its turn within the 10 seconds.
- A look for a wave is over before that, because the reader waits for the event that started it. Panic
  detection's own `seen_viewers` rows of plain chat lines are not waited for: the last ones may be lost, but
  storing those lines writes the same viewers.
- A pending entry that was trimmed from the stream (it keeps 50,000) is dropped without a dead letter.
