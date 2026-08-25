# Redis: single instance vs. high availability

**R6 in the engineering review:** Redis ships as a single in-chart
StatefulSet (`redis.internal.enabled`, `helm/streamtool/templates/redis-statefulset.yaml`).
No Sentinel, no Cluster mode, no automated failover. This page documents
that trade-off explicitly rather than leaving it implicit — read this
before deciding whether the default is right for your deployment.

## Why single-instance is the default

Even after `streamtool:events` migrated to Redis Streams with consumer
groups (see [Architecture § The event bus](Architecture#the-event-bus)),
Redis is still not a cache you can lose and rebuild without consequence —
`streamtool:commands` and `streamtool:tts:queue` remain plain pub/sub with
**no consumer groups, no replay, no durability**, and even the durable
Streams path only survives a *Redis* outage (not just a consumer restart)
because AOF persistence is on — a lost/corrupted volume still loses
whatever wasn't fsynced.

For the default self-hosted profile (one streamer, one deployment, no SLA),
a single Redis instance is the right trade-off: it's one moving part
instead of three-plus (Sentinel needs a minimum of 3 nodes for real quorum),
and self-hosters running this on a single k3s node or a small VPS gain
nothing from HA topology they can't actually place redundantly anyway.

## What changed with the Redis Streams migration

`streamtool:events` — every donation/follow/sub/cheer/chat-command/loyalty
event — is no longer fire-and-forget pub/sub. It's `XADD`'d to a persisted,
bounded stream (`MAXLEN ~ 50000`), and `core`/`overlays`/`ai`/`tts`'s
chat-TTS each consume it through their own Redis Streams consumer group
with `XACK`-based at-least-once delivery and a dead-letter stream for
entries that keep failing. Concretely, this means:

- **A `core` (or `overlays`/`ai`/`tts`) restart no longer drops events.**
  Whatever was `XADD`'d while that service was down is still on the stream
  when it reconnects and resumes its consumer group — this is exactly the
  "what happened between 14:02 and 14:05 during last night's deploy" replay
  gap the old pub/sub design couldn't answer, now answered.
- **A handler crash mid-processing doesn't silently lose the event** — it
  stays pending in that consumer's group until acknowledged or reclaimed
  and retried, up to a redelivery limit, after which it lands in
  `streamtool:events:dlq` instead of blocking everything behind it.
- This is bounded by `MAXLEN`, not unlimited — the stream trims older
  entries once it exceeds ~50,000 (~10,000 for the DLQ). It's durability
  across a restart/outage window, not an infinite audit log (there's a
  separate durable `events` Postgres table for after-the-fact audit/replay
  — see `docs/redis-streams-migration.md` § operational notes).

**`streamtool:commands` and `streamtool:tts:queue` did not migrate** —
deliberately, since both want broadcast-to-every-subscriber semantics
(every connector needs every command addressed to its `target`; the TTS
queue channel is a lossy "now playing" live-view, not state) that don't
map cleanly onto a consumer group's exactly-once-per-group delivery. These
two channels keep the old failure mode described below.

## What you still lose without HA

**If the Redis pod restarts or the node it's on goes down:**

- Every service loses its connection and reconnects automatically (ioredis'
  default retry behavior — no code here disables it). For the two
  remaining pub/sub channels, there's still a window, typically single-digit
  seconds, where:
  - Outbound `OutboundCommand`s from an in-flight action chain (e.g. "send
    a chat message" mid-execution) published on `streamtool:commands`
    during the gap are dropped, same as before the Streams migration.
  - The TTS queue's `streamtool:tts:queue` channel drops its "now playing"
    broadcast to the dashboard for that window — the queue itself isn't
    lost (see [TTS and SFX](TTS-and-SFX)), just the live UI update.
- Inbound platform events (chat messages, follows, subs, raids) on
  `streamtool:events` are **not** dropped the same way anymore — they're
  persisted to the stream and every consumer group resumes from where it
  left off once reconnected. The remaining exposure here is Redis's own
  durability, not the app-level transport: AOF is on
  (`appendfsync everysec` by default), so worst case you can lose
  sub-second-to-a-few-seconds of un-fsynced `XADD`s if the Redis *process*
  itself crashes or the *volume* is lost at the same moment — a Redis pod
  restart alone doesn't lose anything, since the AOF/PVC survives that.
- None of this is data corruption or a crash in the app services — every
  service treats a Redis reconnect as a transient condition and recovers
  cleanly.

**This is a strictly worse failure mode than losing Postgres**, which holds
durable state (actions, triggers, loyalty balances, personas) — but it's a
materially smaller gap than before the Streams migration, and now scoped
to `streamtool:commands`/`streamtool:tts:queue` plus a genuine Redis-process
(not just consumer) outage.

## When to move off the in-chart Redis

Set `redis.internal.enabled: false` and point `redis.externalUrl` at a
Redis you manage yourself (see [Helm Values Reference](Helm-Values-Reference))
if:

- You're running a genuinely 24/7 unattended stream where a multi-second
  gap in chat/event processing during a Redis restart is unacceptable —
  move to a managed Redis with Sentinel/Cluster, or an operator like
  [Redis Operator](https://github.com/spotahome/redis-operator) or
  [Bitnami's Redis chart](https://github.com/bitnami/charts/tree/main/bitnami/redis)
  configured for replication + Sentinel.
- Your cluster already runs a shared Redis for other workloads — reuse it
  instead of standing up a second single-instance one just for this.
- You want Redis backups/point-in-time recovery beyond what a bare
  StatefulSet + PVC gives you (the in-chart Redis has **no backup
  mechanism at all** — see [Operational Runbooks](Operational-Runbooks#redis-restore--recovery)).

## What moving to external HA Redis does and doesn't fix

Sentinel/Cluster failover addresses a different failure mode than the
Streams migration did: **the Redis process/node going down**, not delivery
semantics on top of a healthy Redis. `streamtool:commands`/
`streamtool:tts:queue`'s **drop-not-queue behavior is unchanged** by HA
failover — that's a property of those two channels still being
fire-and-forget pub/sub, not of Redis's own availability. Failover
shortens the outage window from "however long it takes an operator to
notice and restart the pod" to "however long Sentinel takes to promote a
replica" (typically low single-digit seconds) — it does not make those two
channels durable during that window, and never will without their own
migration to a durable transport (out of scope per
`docs/redis-streams-migration.md` — see that doc's "out of scope, left
as-is" section for why commands/tts-queue weren't included).

For `streamtool:events` (already Streams-backed), HA failover *does* help
in one specific way beyond what AOF alone gives you: it protects against
losing the AOF file itself if the node it's on fails permanently (disk
failure, node loss) rather than just restarting — a plain single-instance
Redis with AOF survives a pod restart fine, but a lost PVC/node is still a
lost stream regardless of AOF, since there's no replica holding a second
copy.

**tl;dr:** the Streams migration already fixed dropped events on
`streamtool:events` across a normal restart. HA Redis buys you faster
recovery from a genuine Redis outage, and protects the Streams data itself
against node/volume loss, not against `streamtool:commands`/
`streamtool:tts:queue`'s still-lossy pub/sub — those two would need their
own durability migration, not just a bigger Redis topology.

## See also

- [Architecture](Architecture#the-event-bus) — the pub/sub channel list and
  why `core` is capped at one replica
- [Installation: Kubernetes](Installation-Kubernetes) — `redis.internal.enabled`/
  `redis.externalUrl` values
- [Operational Runbooks](Operational-Runbooks#redis-restart--recovery) —
  what to actually do when Redis goes down
- `helm/streamtool/templates/pdb.yaml` — Redis's PodDisruptionBudget
  deliberately blocks `kubectl drain` from silently evicting the only
  Redis pod (see that file's comments for the full reasoning)
