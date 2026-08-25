# Installation: Kubernetes / Helm

Two charts, in `helm/`:

- **`helm/streamtool`** — the main stack (core, connectors, TTS, AI,
  overlays, dashboard, in-chart Postgres/Redis).
- **`helm/streamtool-public-api`** — the one internet-facing service,
  deployable standalone on a separate host/cluster from the rest.

## Prerequisites

- A Kubernetes cluster and Helm 3
- A container registry you control — the chart's default `image.registry`
  is the maintainer's own private Harbor instance, and **must be
  overridden**

## 1. Push images to your own registry

```bash
# From the repo root, build + push each service (repeat per package —
# image names default to streamtool-<service> via the chart's _helpers.tpl)
docker build -f packages/core/Dockerfile -t <your-registry>/streamtool-core:latest .
docker push <your-registry>/streamtool-core:latest
# ...repeat for twitch, youtube, tiktok, integrations, tts, ai, overlays,
# public-api, dashboard
```

The maintainer's own CI pipeline (`.woodpecker.yml`) does this
automatically against `registry.ctz.fyi` on every push to `main` — see that
file, and `helm-charts/charts/woodpecker/templates/config-service.yaml` in
the sibling `helm-charts` repo for the Woodpecker template it uses, if
you're standing up something similar for your own CI.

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
  --set ingress.host=streamtool.yourdomain.com
```

For anything beyond a quick test, put those secrets in a values file (or
wire up `externalSecrets.enabled` against your own secret store — the chart
supports OpenBao/External Secrets Operator out of the box) rather than
passing them on the command line. See
[Helm Values Reference](Helm-Values-Reference) for every value both charts
accept, which ones are actually enforced as mandatory, and what each one
does — including a couple of gaps (like `DASHBOARD_PUBLIC_URL` not being
templated yet) worth knowing before you deploy.

## 3. Run migrations

Same as Compose — no service runs migrations automatically on boot:

```bash
kubectl exec -n streamtool deploy/streamtool-core -- npm run migrate --workspace @streamtool/db
```

(Or run it as a one-off Job/exec against any pod that has `@streamtool/db`
and `DATABASE_URL` — `core` is the obvious one since it's always present.)
Migration metadata is committed under `packages/db/drizzle/meta/`, so this
works from a fresh image with no local `npm run db:generate` step first.

## Things worth knowing before you deploy

- **`core` cannot run more than one replica.** Its scheduler loops have no
  leader election, so more than one pod means every scheduled trigger fires
  once per pod — see [Architecture](Architecture). Event dispatch itself
  runs over a Redis Streams consumer group now (not plain pub/sub), which
  would technically support sharing work across replicas, but
  `hpa.core.maxReplicas` is still capped at 1 (the `core-hpa` template
  refuses to render above that) as a deliberate safety rail that hasn't
  been revisited since the Streams migration — don't assume raising it is
  safe just because the pub/sub-specific blocker is gone.
- **Postgres and Redis ship as in-chart StatefulSets, not via an operator.**
  Reasonable for a single self-hosted install, but it's a single point of
  failure with no automated failover/backup story built in. For anything
  beyond that, set `postgres.internal.enabled` / `redis.internal.enabled`
  to `false` and point `postgres.externalDatabaseUrl` / `redis.externalUrl`
  at something you manage (e.g. CloudNativePG).
- **`public-api` is the one service meant to be internet-facing.** Running
  it alongside everything else via Compose is a local-dev convenience; the
  standalone `helm/streamtool-public-api` chart is meant for a real
  deployment on a separate host/cluster. Its `core.url`/`core.serviceToken`
  values point it back at the main stack's `core` service.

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
