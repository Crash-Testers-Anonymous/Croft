# Operational Runbooks

Procedures for the operational scenarios called out in the engineering
review (O5): service restarts, migration failures, credential rotation,
Redis/Postgres restore, platform reconnect failures, and Helm rollback.
Written for a single self-hosted install — adjust paths/namespaces for
your own deployment.

Compose commands and Kubernetes commands are both given where they differ.
If you're on Compose, ignore the `kubectl`/Helm sections and vice versa.

## Service restart procedures

**Any single service (Compose):**

```bash
docker compose restart <service>   # e.g. core, twitch, tts
docker compose logs -f <service>   # watch it come back
```

**Any single service (Kubernetes):**

```bash
kubectl rollout restart deployment/streamtool-<service> -n streamtool
kubectl rollout status deployment/streamtool-<service> -n streamtool
```

**What's safe to restart without side effects, and what isn't:**

- `core`, `twitch`, `youtube`, `tiktok`, `integrations`, `ai`, `overlays` —
  safe to restart any time. All in-memory state (trigger evaluation,
  scheduler loops, condition caches) is either reconstructed from Postgres
  on boot or is a short-lived per-event cache (see
  [Architecture](Architecture) and the variable-read cache in
  `packages/core/src/variable-cache.ts` — scoped to a single event, nothing
  persists across a restart to lose).
- `tts` — restarting mid-playback cuts off whatever's currently
  synthesizing/playing. Graceful shutdown (SIGTERM) waits up to 20s for the
  in-flight item to finish before force-exiting (see
  `packages/tts/src/queue.ts`'s `waitForIdle`) — a plain restart already
  does the right thing, just give it a moment before you `kill -9`
  something that looks stuck.
- `dashboard` — completely stateless, restart freely.
- `public-api` — stateless w.r.t. this stack (talks to `core` over HTTP),
  restart freely.
- **`core` cannot run more than one replica** — see
  [Installation: Kubernetes](Installation-Kubernetes). Don't scale it up
  expecting load balancing; it'll double-process every event instead.

**All services at once (Compose):** `docker compose restart` — no defined
startup order beyond what `depends_on: condition: service_healthy` already
expresses (Postgres/Redis health-gate everything else). See
[Installation: Docker Compose](Installation-Docker-Compose).

## Migration failures

No service runs migrations automatically on boot — see
[Installation: Kubernetes](Installation-Kubernetes) and
[Installation: Docker Compose](Installation-Docker-Compose). Migrations are
Drizzle-generated SQL under `packages/db/drizzle/`, applied by:

```bash
npm run migrate --workspace @streamtool/db
```

**If a migration fails partway through:**

1. Drizzle's migrator runs each pending migration file in its own
   transaction — a failure rolls back that one file, it doesn't leave a
   half-applied migration committed. Check which migration failed from the
   error output.
2. Fix whatever the actual failure was (usually a constraint violation from
   data that predates a new `NOT NULL`/unique constraint, or a permissions
   issue if `DATABASE_URL`'s user lacks `CREATE`/`ALTER` on the schema).
3. Re-run `npm run migrate --workspace @streamtool/db` — Drizzle tracks
   applied migrations in its own metadata table and only runs what's still
   pending, so this is safe to re-run after a partial failure.
4. **If you started a new application version against an old schema**
   (DB7 in the engineering review — this project does not currently gate
   startup on schema version), services will generally fail loudly with
   Postgres column-not-found errors rather than silently corrupting data,
   since Drizzle's generated queries reference exact column names. Roll the
   application version back (see Helm rollback below, or
   `docker compose down && git checkout <previous tag> && docker compose up -d --build`
   for Compose) and re-run the migration in the correct order.

## Credential rotation

**`SECRETS_KEY`** (encrypts every OAuth token, integration secret, and the
TikTok session cookie at rest — `packages/shared/src/crypto.ts`, AES-256-GCM):

Rotating this requires **decrypting everything under the old key and
re-encrypting under the new one** — there's no key-versioning scheme, so
you cannot just swap the env var. Rotation is not currently automated; the
migration path is:
1. Add a one-off script (not shipped) that reads every encrypted column
   (`platform_accounts.accessToken`/`refreshToken`, `integrations.config`
   secret fields, TikTok's session cookie column), decrypts with the old
   `SECRETS_KEY`, re-encrypts with the new one, writes it back — all inside
   one transaction per table.
2. Only then update the `SECRETS_KEY` env var / Helm value and restart
   every service.
3. **Do this before rotating** — swapping the env var first without
   re-encrypting the data first will make every existing credential
   permanently undecryptable, forcing every platform/integration to be
   reconnected from scratch.

**`SERVICE_TOKEN`** (shared bearer token, every internal REST API — see
[Architecture](Architecture#auth-model) and
[REST API Reference](REST-API-Reference)):

No versioning either — it's one value across the whole deployment. Rotate
by generating a new one (`openssl rand -base64 32`), updating the env
var/Helm value for every service simultaneously, and restarting all of
them together. There's an unavoidable window where already-running old
pods with the old token can't call already-restarted new pods with the new
one — for Kubernetes, a full `kubectl rollout restart` across every
Deployment roughly at once minimizes this; for Compose,
`docker compose up -d --force-recreate`.

**Per-platform OAuth tokens** (Twitch/YouTube/TikTok): these refresh
themselves automatically — Twitch via `@twurple/auth`'s
`RefreshingAuthProvider`, YouTube via `googleapis`' OAuth2 client, both
persisting the refreshed token back to `platform_accounts` on every use
(see `packages/twitch/src/auth.ts`, `packages/youtube/src/google-auth.ts`).
You don't need to manually rotate these — only re-authenticate from the
Dashboard's connection page if a refresh token itself gets revoked (see
"Platform reconnect failures" below).

## Redis restore / recovery

See [Redis: single instance vs. high availability](Redis-High-Availability)
for the full trade-off discussion. Short version for an actual incident:

**Redis pod crashed/restarted (Compose or k8s):** Nothing to restore —
Redis here holds no durable application state, only pub/sub (ephemeral by
nature) and whatever ephemeral keys individual services use for
short-lived coordination (cooldowns, advisory locks are Postgres-side, not
Redis). Just let it restart; every service reconnects automatically. You
lose whatever events were in flight during the outage window — see the HA
page for exactly what that means.

**Redis PVC/volume actually lost (disk failure, accidental `kubectl delete pvc`):**
There is nothing to restore from — the in-chart Redis has no backup
mechanism (RDB/AOF snapshotting isn't configured by this chart). Recreate
the PVC, let the StatefulSet come back up empty, restart every dependent
service so they re-establish clean subscriptions. No data is recoverable
because none of it was meant to be durable in the first place.

## Postgres restore

**This project does not ship backup automation (DB8 in the review) —
backups are entirely an operator responsibility.** Postgres holds
everything durable: actions, triggers, action steps, platform accounts
(encrypted tokens), loyalty balances, the redemption store, personas,
variables, and (once the DB6 logging fix landed) chat/event logs and
stream sessions.

**Take a backup (Compose):**

```bash
docker compose exec postgres pg_dump -U streamtool -Fc streamtool > streamtool-$(date +%F).dump
```

**Take a backup (Kubernetes):**

```bash
kubectl exec -n streamtool statefulset/streamtool-postgres -- \
  pg_dump -U streamtool -Fc streamtool > streamtool-$(date +%F).dump
```

**Restore from a backup:**

```bash
# Compose
docker compose exec -T postgres pg_restore -U streamtool -d streamtool --clean --if-exists < streamtool-2026-08-01.dump

# Kubernetes
kubectl exec -i -n streamtool statefulset/streamtool-postgres -- \
  pg_restore -U streamtool -d streamtool --clean --if-exists < streamtool-2026-08-01.dump
```

`--clean --if-exists` drops existing objects before recreating them from
the dump — safe for a full restore onto a database that already has the
current (possibly corrupted/incomplete) schema, but this **will destroy
current data**, not merge with it. Stop every service that writes to
Postgres first (`docker compose stop core dashboard ...` /
`kubectl scale deployment --replicas=0 ...` for each) so nothing writes
during the restore window.

**What's in the Postgres PVC, for reference:** the single `postgres-pvc.yaml`
volume (`helm/streamtool/templates/postgres-pvc.yaml`) is the entire
durable state of the application. There is no separate volume per table or
per concern — one PVC, one `pg_dump`/`pg_restore` cycle covers everything.

**Automating this yourself:** the review's DB8 recommendation to "include
optional examples for object-storage backup tools without making them
mandatory" is not yet implemented as a chart feature. In the meantime, a
`CronJob` running the `pg_dump` command above against an S3-compatible
bucket (rclone/mc, or a sidecar like
[pgbackrest](https://pgbackrest.org/)) is the straightforward DIY path —
not shipped, but nothing about this schema/deployment prevents it.

## Platform reconnect failures

**Twitch/YouTube — refresh token revoked or expired:** both platforms'
OAuth libraries refresh access tokens transparently on every use (see
"Credential rotation" above) — a reconnect failure here almost always
means the **refresh token itself** was revoked (streamer revoked app
access from their platform account settings, or the refresh token expired
from prolonged inactivity). Symptom: the connector logs an auth error and
stops receiving events for that platform; no automatic recovery is
possible from a revoked refresh token by design. Fix: re-authenticate from
the Dashboard's connection page for that platform (see
[Connecting Twitch](Connecting-Twitch) / [Connecting YouTube](Connecting-YouTube)).

**TikTok — connection drops (no OAuth, uses a session cookie + WebSocket):**
`packages/tiktok/src/connection-manager.ts` already retries automatically
with exponential backoff (`ExponentialBackoff`) on disconnect — most
transient drops self-heal with no operator action. If it keeps failing
past the backoff ceiling, the session cookie itself has likely expired
(TikTok Live sessions aren't long-lived) — re-connect from the Dashboard,
same as above, to capture a fresh session.

**A platform is "connected" in the Dashboard but no events are arriving:**
Check that service's logs first (`docker compose logs -f twitch` /
`kubectl logs -n streamtool deploy/streamtool-twitch`) — this is more often
a Redis gap on the still-pub/sub `streamtool:commands`/`streamtool:tts:queue`
channels (see the HA page above; `streamtool:events` itself is Streams-backed
now and shouldn't drop) than an actual platform disconnect. Confirm the
connector process itself is healthy (`GET /health` on its port — see
[REST API Reference](REST-API-Reference)) before assuming the platform-side
auth is the problem.

**The Dashboard's on-air (live/offline) indicator looks stuck:** it reflects
the latest `stream_sessions` row and, for Twitch specifically, is
reconciled every 3 minutes against a direct Helix `getStreamByUserId` call
(`packages/twitch/src/reconcile.ts`) that corrects it if a dropped EventSub
online/offline notification ever left it wrong. If it's still stuck past
that window, check `twitch` service logs for reconciler errors rather than
assuming a stale Dashboard cache.

**OBS integration keeps cycling connected/disconnected:** check the
Dashboard's Integrations page first — it now shows the actual underlying
error (`lastError`) next to the disconnected pill, not just "disconnected."
If you're running Docker Compose and OBS is on the host (the common case),
confirm the config uses `ws://host.docker.internal:4455`, not <!-- nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network) -->
`ws://localhost:4455` — `localhost` inside the `integrations` container
means the container itself, not your host machine.

## Configuration changes

**Integration config edits take ~15s to apply, not instantly and not
requiring a restart.** `packages/integrations/src/registry.ts` polls its DB
config table every ~15s and cycles the affected integration's
`disable()`/`enable()` on a diff. Give it that window before assuming an
edit didn't take. This also means an integration's `disable()`/`enable()`
cycle now happens routinely (every config edit), not just at boot/shutdown
— OBS's reconnect-timer handling was hardened specifically for this (a
prior bug could leak a duplicate reconnect timer per cycle and eventually
OOM the whole `integrations` service after enough edits); if you're
running an older build and see `integrations` memory climbing after
repeated OBS config edits, that's the symptom this fix addresses — update.

## Diagnosing with observability signals

If a restart/rollback isn't obviously the fix and you need to actually
find *why* something's slow or failing, turn on the full signal set for a
debugging session rather than guessing from logs alone — see
[Architecture § Observability](Architecture#observability) and
`docs/observability.md`'s "Debugging a real issue: correlating signals"
and "Local dev quick-start" sections for the full walkthrough. Short
version:

```bash
LOG_LEVEL=debug
OTEL_ENABLED=true
PYROSCOPE_ENABLED=true
```

restart the affected service(s), reproduce the issue, then work backward:
a metric spike tells you *when*/*where*, the matching Tempo trace tells
you *which request*, Loki (via that trace's `trace_id`) tells you *why*,
and Pyroscope's flamegraph for that window tells you *why it's slow* if
it's a genuinely expensive code path rather than one bad query. Dial
`LOG_LEVEL` back down (and leave `OTEL_ENABLED`/`PYROSCOPE_ENABLED` off
unless you're running them permanently) once you're done — `debug` is
chatty enough that it's not something to leave on indefinitely on a busy
install, see [Environment Variables § Observability](Environment-Variables#observability).

## Helm rollback

```bash
# See revision history for the release
helm history streamtool -n streamtool

# Roll back to the previous revision
helm rollback streamtool -n streamtool

# Roll back to a specific revision
helm rollback streamtool <revision-number> -n streamtool
```

**Rolling back does not roll back the database schema.** If the revision
you're rolling back to predates a migration that's already been applied,
you'll have a schema mismatch until you've either forward-migrated to
match, or manually reversed the specific migration (Drizzle doesn't
generate `down` migrations by default — check
`packages/db/drizzle/meta/` for what actually ran, and hand-write the
reverse SQL if you truly need to go backward). In practice, rolling back
the **application version** while leaving the schema alone is almost
always the right move — new code that doesn't yet use a new column/table
is harmless; a schema that's ahead of the code rarely breaks anything
(Drizzle only queries columns it knows about).

**`streamtool-public-api` rolls back independently** — it's a separate
Helm release (see [Installation: Kubernetes](Installation-Kubernetes)),
`helm rollback streamtool-public-api ...` if you deployed it standalone.

## See also

- [Redis: single instance vs. high availability](Redis-High-Availability)
- [Installation: Kubernetes](Installation-Kubernetes)
- [Installation: Docker Compose](Installation-Docker-Compose)
- [Architecture](Architecture)
- [Environment Variables](Environment-Variables)
