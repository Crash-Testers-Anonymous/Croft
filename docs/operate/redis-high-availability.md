# Redis: single instance vs. high availability

Redis ships as a single in-chart
StatefulSet (`redis.internal.enabled`, `helm/streamtool/templates/redis-statefulset.yaml`).
No Sentinel, no Cluster mode, no automated failover. This page documents
that trade-off explicitly rather than leaving it implicit — read this
before deciding whether the default is right for your deployment.

## Why single-instance is the default

Events travel over Redis Streams with consumer groups (see
[Architecture § The event bus](../develop/architecture.md#the-event-bus)), but
Redis is not a cache you can lose and rebuild without consequence —
`streamtool:commands` and `streamtool:tts:queue` are plain pub/sub with
**no consumer groups, no replay, no durability**, and even the durable
Streams path only survives a *Redis* outage (not just a consumer restart)
because AOF persistence is on — a lost or corrupted volume loses everything
in it.

For the default self-hosted profile (one streamer, one deployment, no SLA),
a single Redis instance is the right trade-off: it's one moving part
instead of three-plus (Sentinel needs a minimum of 3 nodes for real quorum),
and self-hosters running this on a single k3s node or a small VPS gain
nothing from HA topology they can't actually place redundantly anyway.

## What Redis Streams protect

`streamtool:events` — every donation/follow/sub/cheer/chat-command/loyalty
event — is not fire-and-forget pub/sub. It's `XADD`'d to a persisted,
bounded stream (`MAXLEN ~ 50000`), and `core`, `overlays`, `ai`, `tts`'s
chat-TTS and `integrations` each consume it through their own Redis Streams
consumer groups with `XACK`-based at-least-once delivery and a dead-letter stream for
entries that keep failing. Concretely, this means:

- **A `core` (or `overlays`/`ai`/`tts`/`integrations`) restart doesn't drop
  events.** Whatever was `XADD`'d while that service was down is still on
  the stream when it reconnects and resumes its consumer group. What has
  become pointless by then is skipped on purpose: a retried chat command
  older than a minute, for example.
- **A handler crash mid-processing doesn't silently lose the event** — it
  stays pending in that consumer's group until acknowledged or reclaimed
  and retried, up to 5 deliveries by default, after which it lands in
  `streamtool:events:dlq` instead of blocking everything behind it. A part
  that must not happen twice, such as an alert, goes there without a second
  try.
- This is bounded by `MAXLEN`, not unlimited — the stream trims older
  entries once it exceeds ~50,000 (~10,000 for the DLQ). It's durability
  across a restart/outage window, not an infinite audit log (event logging
  to the `events` Postgres table is a separate, opt-in switch on the
  Dashboard's Settings page).

**`streamtool:commands` and `streamtool:tts:queue` do not use Streams** —
deliberately, since both want broadcast-to-every-subscriber semantics
(every connector needs every command addressed to its `target`; the TTS
queue channel is a lossy "now playing" live-view, not state) that don't
map cleanly onto a consumer group's exactly-once-per-group delivery. These
two channels have the failure mode described below.

## What you still lose without HA

**If the Redis pod restarts or the node it's on goes down:**

- Every service loses its connection and reconnects automatically (ioredis'
  default retry behavior — no code here disables it). For the two
  pub/sub channels, there's a window, typically single-digit
  seconds, where:
  - Outbound `OutboundCommand`s from an in-flight action chain (e.g. "send
    a chat message" mid-execution) published on `streamtool:commands`
    during the gap can be lost.
  - The TTS queue's `streamtool:tts:queue` channel drops its "now playing"
    message to the `tts-player` overlay for that window — the queue itself
    isn't lost (it lives in the `tts` process, see
    [TTS and SFX](../features/tts-and-sfx.md)), but the item of that moment may stay silent.
- Inbound platform events (chat messages, follows, subs, raids) on
  `streamtool:events` are **not** dropped the same way — they're
  persisted to the stream and every consumer group resumes from where it
  left off once reconnected. The exposure here is Redis's own
  durability, not the app-level transport: AOF is on
  (`appendfsync everysec`), so a crash of the Redis process or its node can
  lose about the last second of `XADD`s, and a lost *volume* loses the whole
  stream. A clean Redis pod restart doesn't lose anything, since the AOF/PVC
  survives that.
- The same applies to the short-lived state Redis holds: cooldowns, rate
  limits, who already chatted this stream, automod warnings, and the retry
  list of game effects.
- Redis has a memory cap (`redis.internal.maxmemory`, or `REDIS_MAXMEMORY`
  in Compose, 256mb by default) with the `noeviction` policy. When it is
  full, Redis refuses new writes instead of dropping events that wait.
- None of this is data corruption or a crash in the app services — every
  service treats a Redis reconnect as a transient condition and recovers
  cleanly.

**This is a much milder failure than losing Postgres**, which holds
durable state (actions, triggers, loyalty balances, personas).

## When to move off the in-chart Redis

Set `redis.internal.enabled: false` and point `redis.externalUrl` at a
Redis you manage yourself (see [Helm Values Reference](../install/helm-values.md))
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
  mechanism at all** — see [Operational Runbooks](runbooks.md#redis-restore--recovery)).

Pick one that your Croft services can use through a single `redis://` or
`rediss://` address: they connect with one URL and know nothing of Sentinel
or Cluster themselves (`createRedisClient` in
`packages/shared/src/redis-bus.ts`), so something in front of Redis has to
point that address at the current primary.

## What moving to external HA Redis does and doesn't fix

Sentinel/Cluster failover addresses a different failure mode than the
Streams migration did: **the Redis process/node going down**, not delivery
semantics on top of a healthy Redis. `streamtool:commands`/
`streamtool:tts:queue`'s **drop-not-queue behavior is unchanged** by HA
failover — that's a property of those two channels being
fire-and-forget pub/sub, not of Redis's own availability. Failover
shortens the outage window from "however long it takes an operator to
notice and restart the pod" to "however long Sentinel takes to promote a
replica" (typically low single-digit seconds) — it does not make those two
channels durable during that window, and never will without their own
move to a durable transport (out of scope per
`docs/develop/redis-streams.md` — see that doc's "Out of scope for this
document" paragraph for why commands/tts-queue weren't included).

For `streamtool:events` (already Streams-backed), HA failover *does* help
in one specific way beyond what AOF alone gives you: it protects against
losing the AOF file itself if the node it's on fails permanently (disk
failure, node loss) rather than just restarting — a plain single-instance
Redis with AOF survives a pod restart fine, but a lost PVC/node is still a
lost stream regardless of AOF, since there's no replica holding a second
copy.

**tl;dr:** Streams already prevent dropped events on
`streamtool:events` across a normal restart. HA Redis buys you faster
recovery from a genuine Redis outage, and protects the Streams data itself
against node/volume loss, not against `streamtool:commands`/
`streamtool:tts:queue`'s lossy pub/sub — those two would need their
own durable transport, not just a bigger Redis topology.

## See also

- [Architecture](../develop/architecture.md#the-event-bus) — the channel list and
  why `core` is capped at one replica
- [Installation: Kubernetes](../install/kubernetes.md) — `redis.internal.enabled`/
  `redis.externalUrl` values
- [Operational Runbooks](runbooks.md#redis-restore--recovery) —
  what to actually do when Redis goes down
- `helm/streamtool/templates/redis-statefulset.yaml` — Redis's
  PodDisruptionBudget deliberately blocks `kubectl drain` from silently
  evicting the only Redis pod (the comments in `pdb.yaml` have the full
  reasoning)
