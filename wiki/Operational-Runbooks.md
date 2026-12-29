# Operational Runbooks

Procedures for the usual operational scenarios: service restarts, migration failures, credential rotation,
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

- `core`, `integrations`, `ai`, `overlays` — safe to restart any time.
  Events that arrive meanwhile wait in the Redis stream, and other state is
  read back from Postgres on boot. A command that is published at that very
  moment (a chat reply, an OBS scene change) can be lost.
- `twitch`, `youtube`, `tiktok`, `kick` — safe too, but what happens on the
  platform while the connector is down may be missed: Twitch, for example,
  does not send it again.
- `tts` — restarting mid-playback cuts off whatever's currently
  synthesizing/playing. Graceful shutdown (SIGTERM) waits up to 20s for the
  in-flight item to finish before force-exiting (see
  `packages/tts/src/index.ts`), and what still waits in the queue is
  dropped. Docker itself only waits 10s by default, so on Compose use
  `docker compose restart -t 30 tts`.
- `dashboard` — holds no data, but every restart signs everybody out.
- `public-api` — stateless w.r.t. this stack (talks to `core` over HTTP),
  restart freely.
- **`core` cannot run more than one replica** — see
  [Installation: Kubernetes](Installation-Kubernetes). Don't scale it up
  expecting load balancing: it keeps its WebSocket clients, caches and
  timers in its own process. The Helm chart refuses it, for `core` and for
  every other service except `dashboard`.

**All services at once (Compose):** `docker compose restart`. When the stack
starts with `docker compose up`, Postgres and Redis have to be healthy before
the services that use them start (`depends_on` in `docker-compose.yml`). See
[Installation: Docker Compose](Installation-Docker-Compose).

## Migration failures

`core` applies pending migrations every time it starts, before it does
anything else (`packages/core/src/index.ts`). All other services with a
database connection wait for that, up to 4 minutes, then exit with
`database is still not at this build's newest migration` and are restarted.
Migrations are Drizzle-generated SQL under `packages/db/drizzle/`.

To run them by hand:

```bash
# Compose
make db-migrate

# Kubernetes
kubectl exec -n streamtool deploy/streamtool-core -- node packages/db/dist/migrate.js
```

On Kubernetes you can also set `migrationJob.enabled: true`: the migrations
then run as a Job before each `helm upgrade`, and a failure stops the
upgrade.

**If a migration fails:**

1. `core` logs the error, exits and tries again on each restart; the other
   services keep waiting. Check `docker compose logs core` /
   `kubectl logs -n streamtool deploy/streamtool-core` for the statement that
   failed.
2. All pending migrations run in one transaction, so a failure rolls back
   every one of them. Nothing half-applied stays behind.
3. Fix whatever the actual failure was (usually a constraint violation from
   data that predates a new `NOT NULL`/unique constraint, or a permissions
   issue if `DATABASE_URL`'s user lacks `CREATE`/`ALTER` on the schema).
4. Restart `core`, or run the command above. Drizzle tracks applied
   migrations in its own table (`drizzle.__drizzle_migrations`) and only runs
   what's still pending, so this is safe to repeat.
5. If you cannot fix it now, go back to the version you had: the database is
   still at its schema. See Helm rollback below, or
   `docker compose down && git checkout <previous tag> && docker compose up -d --build`
   for Compose.

## Credential rotation

**`SECRETS_KEY`** (encrypts every OAuth token, integration secret, and the
TikTok session cookie at rest — `packages/shared/src/crypto.ts`, AES-256-GCM):

Rotating this requires **decrypting everything under the old key and
re-encrypting under the new one** — there's no key-versioning scheme, so
you cannot just swap the env var. Rotation is not currently automated; the
migration path is:
1. Stop the services and add a one-off script (not shipped) that reads every
   encrypted value, decrypts with the old `SECRETS_KEY`, re-encrypts with the
   new one, writes it back — all inside one transaction per table. Encrypted
   are:
   - `platform_accounts`: `oauth_client_id`, `oauth_client_secret`,
     `access_token` (for TikTok this is the session cookie), `refresh_token`
   - `integrations.config`: the secret fields of each integration (its
     `secretFields` in `packages/integrations/src/integrations/`), the API
     keys of the TTS engines and `publicApiServiceToken`
   - `websocket_client_instances.auth_header_value`
   - `guest_channels`: `access_token`, `refresh_token`
   - `now_playing_config`: `spotify_refresh_token` and the secrets inside
     `settings`
2. Only then update the `SECRETS_KEY` env var / Helm value and restart
   every service.
3. **Do step 1 before rotating** — swapping the env var first without
   re-encrypting the data first will make every existing credential
   undecryptable for as long as the new key is in place, forcing every platform/integration to be
   reconnected from scratch.

**`SERVICE_TOKEN`** (shared bearer token, every internal REST API — see
[Architecture](Architecture#auth-model) and
[REST API Reference](REST-API-Reference)):

No versioning either — it's one value across the whole deployment. Rotate
by generating a new one (`openssl rand -base64 32`), updating the env
var/Helm value for every service simultaneously (and `core.serviceToken` of a
separate `streamtool-public-api` release), and restarting all of
them together. There's an unavoidable window where already-running old
pods with the old token can't call already-restarted new pods with the new
one — for Kubernetes, a full `kubectl rollout restart` across every
Deployment roughly at once minimizes this; for Compose,
`docker compose up -d --force-recreate`.

**Per-platform OAuth tokens** (Twitch/YouTube/Kick): these refresh
themselves automatically — Twitch via `@twurple/auth`'s
`RefreshingAuthProvider`, YouTube via `@googleapis/youtube`'s OAuth2 client,
Kick when its API answers `401` — each
persisting the refreshed token back to `platform_accounts`
(see `packages/twitch/src/auth.ts`, `packages/youtube/src/google-auth.ts`,
`packages/kick/src/auth.ts`). TikTok has no OAuth.
You don't need to manually rotate these — only re-authenticate from the
Dashboard's Platforms page if a refresh token itself gets revoked (see
"Platform reconnect failures" below).

## Redis restore / recovery

See [Redis: single instance vs. high availability](Redis-High-Availability)
for the full trade-off discussion. Short version for an actual incident:

**Redis pod crashed/restarted (Compose or k8s):** Nothing to restore. Redis
writes everything to an append-only file on its volume (synced every second),
so the event stream and short-lived state such as cooldowns come back with it.
Just let it restart; every service reconnects automatically. Commands and
"now playing" updates of the outage itself are lost, and after a hard crash
up to about a second of events — see the HA page.

**Redis refuses writes (`OOM command not allowed` in the logs):** it reached
its memory cap, 256mb by default. Raise `redis.internal.maxmemory` (Helm) or
`REDIS_MAXMEMORY` (Compose) and restart Redis.

**Redis PVC/volume actually lost (disk failure, accidental `kubectl delete pvc`):**
There is nothing to restore from — the append-only file is on that same
volume, and the chart makes no backups of it. Recreate the PVC, let the
StatefulSet come back up empty, and restart every service, so that each
creates its consumer group again. You lose the events that were not handled
yet, the dead-letter stream, cooldowns and similar short-lived state.
Everything else is in Postgres.

**Events end up in the dead-letter stream:** see the newest, with the reason
each was given up:

```bash
# Compose
docker compose exec redis redis-cli XREVRANGE streamtool:events:dlq + - COUNT 20

# Kubernetes
kubectl exec -n streamtool statefulset/streamtool-redis -- redis-cli XREVRANGE streamtool:events:dlq + - COUNT 20
```

Nothing reads that stream again by itself. It keeps the newest 10,000 or so.
The entries hold viewer names and messages, so do not paste them in public.

## Postgres restore

**This project does not ship backup automation —
backups are entirely an operator responsibility.** Postgres holds
everything durable: actions, triggers, action steps, platform accounts
(encrypted tokens), loyalty balances, the redemption store, personas,
variables, stream sessions, and chat/event logs if you switched those on.

**Keep `SECRETS_KEY` with your backups, in a separate safe place.** Without it
the tokens and integration secrets in a dump cannot be read.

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

**What is not in Postgres:** files you uploaded are on volumes of their own,
so back those up too: custom overlays, sound effects, clips, plugins and user
integrations. In the Helm chart they are the PVCs `streamtool-overlay-user`,
`streamtool-sfx`, `streamtool-clips`, `streamtool-plugins` and
`streamtool-user-integrations`; in Compose the volumes `sfx-data` and
`clips-data` and the folders `packages/overlays/user`, `plugins` and
`user-integrations`. Everything else is in the single `streamtool-postgres`
PVC (`helm/streamtool/templates/postgres-pvc.yaml`).

**Automating this yourself:** a
`CronJob` running the `pg_dump` command above against an S3-compatible
bucket (rclone/mc, or a sidecar like
[pgbackrest](https://pgbackrest.org/)) is the straightforward DIY path —
not shipped, but nothing about this schema/deployment prevents it.

### Moving an older database to a new major version

The bundled Postgres does not convert data of an older major version. It leaves
the data alone and stops with "there appears to be PostgreSQL data in ...". To
move over, dump the data with the old version and load it into the new one.
Compose, for data written by version 17 (`cat` the volume's `PG_VERSION` file if
you are not sure which version it was):

```bash
docker compose down
docker run -d --name old-db -v streamtool_postgres-data:/var/lib/postgresql/data postgres:17-alpine
docker exec old-db pg_dump -U streamtool streamtool > croft.sql
docker rm -f old-db

# Look at croft.sql first: the next line deletes the old data.
docker volume rm streamtool_postgres-data

docker compose up -d postgres
docker compose exec -T postgres psql -U streamtool streamtool < croft.sql
docker compose up -d
```

With the chart's own Postgres, the volume is the `<release>-postgres` PVC. Make
the dump **before** you upgrade to a chart version with a newer major version,
while the old one still runs:

```bash
kubectl exec -n streamtool <release>-postgres-0 -- pg_dump -U streamtool streamtool > croft.sql

# Look at croft.sql first: these lines delete the old data.
kubectl scale -n streamtool statefulset/<release>-postgres --replicas=0
kubectl delete -n streamtool pvc/<release>-postgres

helm upgrade <release> helm/streamtool -n streamtool -f <your values>
kubectl exec -i -n streamtool <release>-postgres-0 -- psql -U streamtool streamtool < croft.sql
```

`core` may have made empty tables in the new database by then, and the load
fails on them. In that case scale `core` down, drop and create the database, and
load again. If the old version is already gone, set
`postgres.internal.image` back to it for the dump (for version 17 and older the
chart version from before the change, which mounts the volume where they expect
it).

## Platform reconnect failures

**Twitch/YouTube — refresh token revoked or expired:** both platforms'
OAuth libraries refresh access tokens transparently on every use (see
"Credential rotation" above) — a reconnect failure here almost always
means the **refresh token itself** was revoked (streamer revoked app
access from their platform account settings, or the refresh token expired
from prolonged inactivity). Symptom: the connector logs an auth error and
stops receiving events for that platform; no automatic recovery is
possible from a revoked refresh token by design. Fix: re-authenticate from
the Dashboard's Platforms page (see
[Connecting Twitch](Connecting-Twitch) / [Connecting YouTube](Connecting-YouTube)).
Twitch picks the new sign-in up within 30 seconds. For YouTube, restart the
`youtube` service afterwards: it only notices by itself when a *different*
account was connected.

**TikTok — connection drops (no OAuth, uses your @username and optionally a
session cookie):** `packages/tiktok/src/connection-manager.ts` retries
automatically and without end, with growing pauses of up to about a minute —
most transient drops self-heal with no operator action. Failed attempts while
you are not live are normal. If it keeps failing while you are live, check the
username on the Platforms page, and if you filled in a session cookie, enter a
fresh one; changes are picked up within 30 seconds.

**A platform is "connected" in the Dashboard but no events are arriving:**
Check that service's logs first (`docker compose logs -f twitch` /
`kubectl logs -n streamtool deploy/streamtool-twitch`). Then confirm the
connector process itself is healthy (`GET /ready` on its port; `/health` of
`youtube` and `tiktok` also says whether they are connected — see
[REST API Reference](REST-API-Reference)). If the connector is fine, look at
the reading side: `redis-cli XINFO GROUPS streamtool:events:stream` shows for
each consumer group how many events are not delivered yet (`lag`) or not
finished (`pending`). A number that keeps growing for `core-consumers` means
`core` is the problem, not the platform.

**The Dashboard's on-air (live/offline) indicator looks stuck:** it reflects
the latest `stream_sessions` row and, for Twitch specifically, is
reconciled every 3 minutes against a direct Helix `getStreamByUserId` call
(`packages/twitch/src/reconcile.ts`) that corrects it if a dropped EventSub
online/offline notification ever left it wrong. If it's still stuck past
that window, check `twitch` service logs for reconciler errors rather than
assuming a stale Dashboard cache.

**OBS integration keeps cycling connected/disconnected:** check the
Dashboard's Integrations page first — it shows the actual underlying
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
edit didn't take. Only that integration reconnects; the others keep running.

Platform accounts work the same way, checked every 30 seconds. Environment
variables are only read at start: change them, then run `docker compose up -d`
(a plain `restart` keeps the old values) or `helm upgrade`.

## Diagnosing with observability signals

If a restart/rollback isn't obviously the fix and you need to actually
find *why* something's slow or failing, turn on the full signal set for a
debugging session rather than guessing from logs alone — see
[Architecture § Observability](Architecture#observability) and
`docs/observability.md`'s "Debugging a real issue: correlating signals"
and "Local dev quick-start" sections for the full walkthrough. Short
version (Compose; set the `ALLOY_*_URL` addresses to your own first):

```bash
OTEL_ENABLED=true
PYROSCOPE_ENABLED=true
```

run `docker compose up -d`, reproduce the issue, then work backward:
a metric spike tells you *when*/*where*, the matching Tempo trace tells
you *which request*, Loki (via that trace's `trace_id`) tells you *why*,
and Pyroscope's flamegraph for that window tells you *why it's slow* if
it's a genuinely expensive code path rather than one bad query. Turn
`OTEL_ENABLED`/`PYROSCOPE_ENABLED` off again
unless you're running them permanently once you're done, see [Environment Variables § Observability](Environment-Variables#observability).

## Helm rollback

```bash
# See revision history for the release
helm history streamtool -n streamtool

# Roll back to the previous revision
helm rollback streamtool -n streamtool

# Roll back to a specific revision
helm rollback streamtool <revision-number> -n streamtool
```

**Rolling back does not roll back the database schema.** The older version
runs against the newer schema: it accepts a database that is ahead of it, and
Drizzle only queries columns it knows about. In practice, rolling back the
**application version** while leaving the schema alone is almost always the
right move. It only breaks when a migration removed or renamed something the
older version uses. Drizzle doesn't generate `down` migrations, so then you
either go forward again, restore a backup from before the upgrade, or
hand-write the reverse SQL (`packages/db/drizzle/` has every migration).

**`streamtool-public-api` rolls back independently** — it's a separate
Helm release (see [Installation: Kubernetes](Installation-Kubernetes)),
`helm rollback streamtool-public-api ...` if you deployed it standalone.

## See also

- [Redis: single instance vs. high availability](Redis-High-Availability)
- [Installation: Kubernetes](Installation-Kubernetes)
- [Installation: Docker Compose](Installation-Docker-Compose)
- [Architecture](Architecture)
- [Environment Variables](Environment-Variables)
