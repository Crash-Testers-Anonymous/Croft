# Installation: Kubernetes / Helm

Two charts, in `helm/`:

- **`helm/streamtool`** — the main stack (core, connectors, TTS, AI,
  overlays, dashboard, in-chart Postgres/Redis).
- **`helm/streamtool-public-api`** — the one internet-facing service,
  deployable standalone on a separate host/cluster from the rest.

## Prerequisites

- A Kubernetes cluster and Helm 3
- A container registry you control. `image.registry` has no default: the
  chart does not render without it

## 1. Push images to your own registry

```bash
# From the repo root, build + push each service (repeat per package —
# image names default to streamtool-<service> via the chart's _helpers.tpl)
docker build -f packages/core/Dockerfile -t <your-registry>/streamtool-core:latest .
docker push <your-registry>/streamtool-core:latest
# ...repeat for twitch, youtube, tiktok, kick, integrations, tts, ai,
# overlays, public-api, dashboard
```

The maintainer's own CI pipeline (`.github/workflows/ci.yml`) builds and
pushes the images with a shared GitHub Actions workflow. It builds only the
images whose own package, or a shared path such as `packages/shared` or
`packages/db`, changed — so not every image has every tag.

## 2. Deploy

```bash
helm install streamtool ./helm/streamtool \
  --namespace streamtool --create-namespace \
  --set image.registry=<your-registry> \
  --set image.tag=latest \
  --set auth.secretsKey=$(openssl rand -base64 32) \
  --set auth.serviceToken=$(openssl rand -base64 32) \
  --set auth.coreWsToken=$(openssl rand -base64 32) \
  --set auth.dashboardSessionSecret=$(openssl rand -base64 32) \
  --set auth.overlaysToken=$(openssl rand -hex 32) \
  --set auth.postgresPassword=$(openssl rand -hex 32) \
  --set ingress.host=streamtool.yourdomain.com
```

Use hex, not base64, for the Postgres password: the chart puts it into a
connection URL as it is. The chart installs into its own `namespace` value
(default `streamtool`), so set that too if you use another namespace.

To load overlays in OBS on a computer outside the cluster, also set
`ingress.overlaysHost` to a second host name.

For anything beyond a quick test, put those secrets in a values file (or
wire up `externalSecrets.enabled` against your own secret store — the chart
supports OpenBao/External Secrets Operator out of the box) rather than
passing them on the command line. See
[Helm Values Reference](helm-values.md) for every value both charts
accept, which ones are actually enforced as mandatory, and what each one
does.

## 3. Migrations

Same as Compose — `core` applies the migrations every time it starts, and
the other services that use the database wait for that (up to 4 minutes; the
startup probe allows 5). There is nothing to run on a normal install or
upgrade. To run them by hand:

```bash
kubectl exec -n streamtool deploy/streamtool-core -- \
  sh -c 'cd /repo/packages/db && node dist/migrate.js'
```

`migrationJob.enabled: true` runs them in a Helm hook before each upgrade
instead, so a failed migration stops the rollout.

## Things worth knowing before you deploy

- **Every service runs exactly one replica.** The chart refuses to render
  with more for all of them except `dashboard`. Commands to the connectors
  go over plain Redis pub/sub, so each extra pod would act on every command
  again, and `core` keeps queues and WebSocket clients in one pod's memory —
  see [Architecture](../develop/architecture.md). Keep `dashboard` at 1 too: each pod makes
  its own session key, so a login on one pod is not valid on another.
- **`kubectl drain` stops at these pods.** Each has a PodDisruptionBudget
  that blocks eviction of its only pod. Delete the pod yourself, or set
  `services.<name>.pdb.enabled: false`.
- **Postgres and Redis ship as in-chart StatefulSets, not via an operator.**
  Reasonable for a single self-hosted install, but it's a single point of
  failure with no automated failover/backup story built in. For anything
  beyond that, set `postgres.internal.enabled` / `redis.internal.enabled`
  to `false` and point `postgres.externalDatabaseUrl` / `redis.externalUrl`
  at something you manage (e.g. CloudNativePG).
- **Kick webhooks need their own route.** The Ingress sends everything to the
  dashboard; see [Connecting Kick](../connect/kick.md).
- **`public-api` is the one service meant to be internet-facing.** Running
  it alongside everything else via Compose is a local-dev convenience; the
  standalone `helm/streamtool-public-api` chart is meant for a real
  deployment on a separate host/cluster. Its `core.url`/`core.serviceToken`
  values point it back at the main stack's `core` service.

## Upgrading the chart from 0.1.0 to 0.2.0

- `image.registry` has no default any more: set it to your own registry, in
  both charts.
- `ingress.exposeOverlays` is gone. Set `ingress.overlaysHost` to a host name
  for the overlays instead. The upgrade stops with a message while the old key is
  still set.
- `chatLogging.enabled` is gone; it did nothing. Remove it.
- `auth.overlaysToken` is required.
- The chart's own Postgres keeps its data in another place. Read
  [Moving an older database](../operate/runbooks.md) before you upgrade.
- The migration job only runs before an upgrade. On a first install `core`
  creates the tables itself.

## Deploy public-api separately

```bash
helm install streamtool-public-api ./helm/streamtool-public-api \
  --namespace streamtool-public-api --create-namespace \
  --set image.registry=<your-registry> \
  --set core.url=https://core.internal.yourdomain.com \
  --set core.serviceToken=<same SERVICE_TOKEN as the main stack> \
  --set viewerAuth.sessionSecret=$(openssl rand -base64 32) \
  --set viewerAuth.twitchClientId=<viewer-scoped Twitch app client id> \
  --set viewerAuth.twitchClientSecret=<...> \
  --set viewerAuth.twitchRedirectUri=https://viewer-api.yourdomain.com/auth/twitch/callback \
  --set ingress.host=viewer-api.yourdomain.com
```

See `helm/streamtool-public-api/README.md` for the full values list —
CORS allowlist, rate limiting, cache TTL, and External Secrets wiring all
live there too.
