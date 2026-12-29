# Installation: Kubernetes / Helm

Two charts, in `helm/`:

- **`helm/croft`** — the main stack (core, connectors, TTS, AI,
  overlays, dashboard, in-chart Postgres/Redis).
- **`helm/croft-public-api`** — the one internet-facing service,
  deployable standalone on a separate host/cluster from the rest.

Each release publishes both, with the version of the images they install.

## Prerequisites

- A Kubernetes cluster and Helm 3

## 1. Deploy

```bash
helm install croft oci://ghcr.io/crash-testers-anonymous/charts/croft \
  --namespace croft --create-namespace \
  --set auth.secretsKey=$(openssl rand -base64 32) \
  --set auth.serviceToken=$(openssl rand -base64 32) \
  --set auth.coreWsToken=$(openssl rand -base64 32) \
  --set auth.dashboardSessionSecret=$(openssl rand -base64 32) \
  --set auth.overlaysToken=$(openssl rand -hex 32) \
  --set auth.postgresPassword=$(openssl rand -hex 32) \
  --set ingress.host=croft.yourdomain.com
```

Use hex, not base64, for the Postgres password: the chart puts it into a
connection URL as it is. The chart installs into its own `namespace` value
(default `croft`), so set that too if you use another namespace.

Without `--version` Helm takes the newest release. Releases and what changed in
them: [GitHub releases](https://github.com/Crash-Testers-Anonymous/Croft/releases).

Overlays for OBS use the same host name: copy their links from the dashboard. The
viewers' pages do too once `publicApiUrl` names the `croft-public-api` service.

For anything beyond a quick test, put those secrets in a values file (or
wire up `externalSecrets.enabled` against your own secret store — the chart
supports OpenBao/External Secrets Operator out of the box) rather than
passing them on the command line. See
[Helm Values Reference](helm-values.md) for every value both charts
accept, which ones are actually enforced as mandatory, and what each one
does.

## 2. Migrations

Same as Compose — `core` applies the migrations every time it starts, and
the other services that use the database wait for that (up to 4 minutes; the
startup probe allows 5). There is nothing to run on a normal install or
upgrade. To run them by hand:

```bash
kubectl exec -n croft deploy/croft-core -- \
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
  standalone `helm/croft-public-api` chart is meant for a real
  deployment on a separate host/cluster. Its `core.url`/`core.serviceToken`
  values point it back at the main stack's `core` service.

## Upgrading an older chart

The chart was called `streamtool` and had version 0.1 or 0.2. Upgrade the same
release with the new chart, and:

- Set `nameOverride: streamtool` and `namespace` to the namespace it is in
  (the default was `streamtool`). Without them Kubernetes refuses the upgrade, or
  you get a second, empty install.
- If you use `externalSecrets`, set `externalSecrets.remoteRefKey` to what it was
  (the default was `streamtool/production`).
- Remove `image.registry` and `image.tag`: the images are published now, under
  names that start with `croft-`.
- `ingress.exposeOverlays` is gone. The overlays answer on `ingress.host`, or
  also on a name of their own with `ingress.overlaysHost`. The upgrade stops with a message while the old key is
  still set.
- `chatLogging.enabled` is gone; it did nothing. Remove it.
- `auth.overlaysToken` is required.
- The chart's own Postgres keeps its data in another place. Read
  [Moving an older database](../operate/runbooks.md) before you upgrade.
- The migration job only runs before an upgrade. On a first install `core`
  creates the tables itself.

## Your own images

Build them from the repository's root and point the chart at your registry with
`image.registry` and `image.tag`:

```bash
docker build -f packages/core/Dockerfile -t <your-registry>/croft-core:<tag> .
```

## Deploy public-api separately

```bash
helm install croft-public-api oci://ghcr.io/crash-testers-anonymous/charts/croft-public-api \
  --namespace croft-public-api --create-namespace \
  --set core.url=https://core.internal.yourdomain.com \
  --set core.serviceToken=<same SERVICE_TOKEN as the main stack> \
  --set viewerAuth.sessionSecret=$(openssl rand -base64 32) \
  --set viewerAuth.twitchClientId=<viewer-scoped Twitch app client id> \
  --set viewerAuth.twitchClientSecret=<...> \
  --set viewerAuth.twitchRedirectUri=https://viewer-api.yourdomain.com/auth/twitch/callback \
  --set ingress.host=viewer-api.yourdomain.com
```

See `helm/croft-public-api/README.md` for the full values list —
CORS allowlist, rate limiting, cache TTL, and External Secrets wiring all
live there too.
