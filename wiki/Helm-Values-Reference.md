# Helm Values Reference

Mandatory vs. optional `values.yaml` keys for both charts, and what each one
actually does at runtime — a companion to
[Environment Variables](Environment-Variables) (which covers the Docker
Compose `.env` side) and [Installation: Kubernetes](Installation-Kubernetes)
(which covers the deploy steps). Source of truth if this drifts:
`helm/streamtool/values.yaml` + `helm/streamtool/templates/secrets.yaml` /
`_helpers.tpl`, and the equivalent files under `helm/streamtool-public-api/`.

"Mandatory" here means the chart's template **enforces** it with Helm's
`required` function — `helm install`/`upgrade` fails immediately with a
clear error if it's blank (unless `externalSecrets.enabled: true`, in which
case the value comes from your secret store instead and the in-chart
default is never checked — see [§ External Secrets](#external-secrets-alternative)
below).

## `helm/streamtool` (main stack)

### Mandatory

| Key | Backs | What it's for |
|---|---|---|
| `auth.secretsKey` | `SECRETS_KEY` | AES-256-GCM key encrypting every stored credential (OAuth tokens, integration secrets, TikTok session cookie) |
| `auth.serviceToken` | `SERVICE_TOKEN` | Bearer token every service's internal REST API requires — see [REST API Reference](REST-API-Reference) |
| `auth.coreWsToken` | `CORE_WS_TOKEN` | Token `core`'s WebSocket server requires for its `Auth` request — see [WebSocket API](WebSocket-API) |
| `auth.dashboardSessionSecret` | `DASHBOARD_SESSION_SECRET` | Encrypts the dashboard's session cookie |
| `auth.postgresPassword` | `POSTGRES_PASSWORD` | **Only required when `postgres.internal.enabled: true`** (the default) — the in-chart Postgres StatefulSet's password. Not required if you set `postgres.internal.enabled: false` and supply `postgres.externalDatabaseUrl` instead, since that URL carries its own credentials. |

Generate each secret value with `openssl rand -base64 32`. None of these
have a working default — the chart deliberately fails closed rather than
deploying with an empty/guessable secret.

### Optional (has a default, or blank is a valid "off" state)

| Key | Default | What it's for |
|---|---|---|
| `image.registry` | `registry.example.com/library` | **You must override this** for any deployment that isn't the maintainer's own — it's their private registry. See [Installation: Kubernetes](Installation-Kubernetes). |
| `image.tag` | `""` (falls back to `Chart.AppVersion`) | Pin a specific build instead of the chart's bundled version |
| `image.pullPolicy` | `IfNotPresent` | Set `Always` if you're iterating on `:latest` |
| `image.pullSecrets` | `[]` | Needed if `image.registry` requires auth |
| `namespace` | `streamtool` | |
| `ingress.enabled` / `.className` / `.host` / `.tls.*` | Traefik on k3s, `streamtool.example.com` | `ingress.host` almost always needs changing |
| `ingress.exposeOverlays` | `false` | Only needed if OBS runs on a different machine than the cluster and can't reach the overlays ClusterIP Service directly |
| `postgres.internal.enabled` | `true` | Set `false` + fill `postgres.externalDatabaseUrl` to use a managed/external Postgres instead of the in-chart StatefulSet |
| `postgres.internal.storage.size` / `.storageClass` | `8Gi` / cluster default | |
| `redis.internal.enabled` | `true` | Set `false` + fill `redis.externalUrl` for an external Redis |
| `redis.internal.storage.size` / `.storageClass` | `2Gi` / cluster default | |
| `ollama.url` | `http://ollama:11434` | Backend for the `ai` service — this chart does not deploy Ollama itself, point it at whatever you run (Ollama or any OpenAI-compatible endpoint, see [AI Personas](AI-Personas)) |
| `auth.overlaysToken` | `""` | Recommended, not enforced — blank means overlay WS/mutating endpoints are unauthenticated. See [Overlays](Overlays). |
| `auth.oidc.realmUrl` / `.clientId` / `.clientSecret` | `""` | Optional generic OIDC SSO for the dashboard (any standards-compliant provider — Keycloak, Authentik, Auth0, Okta, Zitadel, etc.) — blank disables it entirely |
| `chatLogging.enabled` | `true` | Forwarded to every connector as `CHAT_LOGGING_ENABLED` |
| `persistence.storageClass` | cluster default | Applies to all five PVCs below |
| `persistence.overlayUser.size` | `1Gi` | Custom user-overlay uploads (`overlays` service) |
| `persistence.sfx.size` | `2Gi` | TTS/SFX audio files (`tts` service) |
| `persistence.plugins.size` | `512Mi` | `core`'s `plugins/` volume — see [Plugins and SDK](Plugins-and-SDK) for current status of what actually reads from it |
| `persistence.userIntegrations.size` | `512Mi` | `integrations`' own `user-integrations/` volume — a separate mount from `core`'s `plugins/` above, holding user-authored `type: "integration"` plugins only (see [Plugins and SDK](Plugins-and-SDK)) |
| `persistence.clips.size` | `5Gi` | Locally-uploaded clip video files for the `clips` overlay (`overlays` service) — sized larger than sfx/overlayUser since video clips run considerably bigger than audio/overlay assets |
| `services.<name>.replicaCount` | `1` for every service | `core` **cannot** be raised above 1 (see `hpa.core` below) |
| `services.<name>.resources.*` | per-service defaults, heaviest on `core`/`tts`/`ai`/`dashboard` | Tune to your cluster |
| `services.integrations.oscUdpPort` | `9000` | ClusterIP-only, never routed through ingress — matches the loopback-only OSC bind in Docker Compose |
| `hpa.core.maxReplicas` | `1`, hard-capped | The `core-hpa` template **refuses to render** above 1. `core`'s scheduler loops have no leader election, so more than one replica means every scheduled trigger fires once per pod regardless. Event dispatch itself now runs over a Redis Streams consumer group (see [Architecture](Architecture)) rather than plain pub/sub, which would technically support sharing that part of the work across replicas — but this cap is left in place as a deliberate, not-yet-revisited safety rail, not lifted just because the pub/sub-specific blocker is gone |
| `hpa.tts.enabled` / `.minReplicas` / `.maxReplicas` | `true` / `1` / `3` | `tts` has no such constraint |
| `externalSecrets.enabled` | `false` | See [§ External Secrets](#external-secrets-alternative) |

### What's actually wired into each service's env

Every service gets a common set (`streamtool.commonEnv` in `_helpers.tpl`):
`NODE_ENV=production`, `PORT`, `SECRETS_KEY`, `SERVICE_TOKEN`,
`DATABASE_URL`, `REDIS_URL`, `CHAT_LOGGING_ENABLED`. On top of that:

| Service | Extra env vars | From |
|---|---|---|
| `core` | `CORE_WS_TOKEN` | `auth.coreWsToken` |
| `dashboard` | `CORE_URL` (computed), `DASHBOARD_SESSION_SECRET`, and `REALM_URL`/`CLIENT_ID`/`CLIENT_SECRET` **only if** `auth.oidc.realmUrl` is set | `auth.dashboardSessionSecret`, `auth.oidc.*` |
| `overlays` | `OVERLAYS_TOKEN` | `auth.overlaysToken` |
| `ai` | `OLLAMA_URL` | `ollama.url` |
| `integrations` | (none beyond common — plus the `osc-udp` container port) | |
| `twitch` / `youtube` / `kick` / `tiktok` / `tts` | common only | `kick` (default port 4009, see [Connecting Kick](Connecting-Kick)) has no OAuth env vars of its own either — same BYO-app-via-Dashboard model as `youtube` |

**Known gap**: none of the observability env vars (`LOG_LEVEL`,
`OTEL_*`, `PYROSCOPE_*`, `NEXT_PUBLIC_FARO_*`/`FARO_*` — see
[Environment Variables § Observability](Environment-Variables#observability)
and [Architecture § Observability](Architecture#observability)) are
templated into this chart today — confirmed against `_helpers.tpl`'s
`streamtool.commonEnv` and every `templates/*-deployment.yaml`. Structured
logging still works (it's always on, defaulting to `LOG_LEVEL=info`
outside dev), but turning on OTel/Pyroscope/Faro on a Kubernetes
deployment currently means patching the chart yourself (add the vars to
`commonEnv` / the `dashboard` deployment's `build.args`-equivalent) rather
than setting a `values.yaml` key — this is a gap in the chart, not a
limitation of the underlying feature (Docker Compose already wires all of
it, see `docker-compose.yml`'s `x-common-env`).

**Known gap**: `DASHBOARD_PUBLIC_URL` (see
[Environment Variables](Environment-Variables) — it's what the dashboard
uses to build the exact Twitch/YouTube OAuth redirect URIs shown on the
Platforms page) is **not currently templated anywhere in this chart** —
confirmed against `dashboard-deployment.yaml` and `configmap.yaml`. Until
it's added, the redirect URI shown in-app will use whatever the container's
default/blank value produces, not your real `ingress.host`. Work around it
today with `kubectl set env deployment/<release>-dashboard
DASHBOARD_PUBLIC_URL=https://<ingress.host>` after install, or patch the
chart yourself and register the Twitch/Google apps against the URI that
actually shows up once that's set.

## `helm/streamtool-public-api` (standalone viewer-facing API)

Independent chart, independent Secret, meant to run on a separate
host/cluster from the main stack — see
[Installation: Kubernetes](Installation-Kubernetes).

### Mandatory

| Key | Backs | What it's for |
|---|---|---|
| `core.serviceToken` | `SERVICE_TOKEN` | Same `SERVICE_TOKEN` value as the main stack — this is how `public-api` authenticates *to* `core`'s REST API as a client (see [REST API Reference](REST-API-Reference)) |
| `viewerAuth.sessionSecret` | `PUBLIC_API_SESSION_SECRET` | Signs the viewer session cookie issued after Twitch OAuth login |

### Optional

| Key | Default | What it's for |
|---|---|---|
| `core.url` | `https://core.example.com` | **Must be set** to the main stack's real `core` URL, even though the chart doesn't `required`-enforce it — a placeholder default will simply fail every request |
| `image.registry` / `.repository` / `.tag` / `.pullPolicy` / `.pullSecrets` | maintainer's private Harbor, `streamtool-public-api`, `""`, `IfNotPresent`, `[]` | Same override note as the main chart |
| `viewerAuth.twitchClientId` / `.twitchClientSecret` | `""` | A **separate**, viewer-scoped (identity-only) Twitch Developer app — not the streamer's broadcaster app from the main stack. Blank means Twitch viewer login doesn't work, everything else still does. |
| `viewerAuth.twitchRedirectUri` | `https://viewer-api.example.com/auth/twitch/callback` | Must match what you register with the viewer Twitch app |
| `viewerAuth.twitchExtensionSecret` | `""` | Only needed once a Twitch Extension exists on top of this API |
| `viewerAuth.sessionTtlSeconds` | `604800` (7 days) | |
| `cors.allowedOrigins` | `["https://www.example.com"]` | Origins allowed to call this API directly from a browser — set to your real public frontend's origin(s) |
| `cors.allowTwitchExtensionFraming` | `true` | Allows embedding in a Twitch Extension iframe |
| `rateLimit.windowMs` / `.max` | `60000` / `60` | This is the one genuinely internet-facing surface in the whole project — tune deliberately, don't just raise it |
| `cacheTtlMs` | `20000` | |
| `trustProxy` | `true` | Only correct if a reverse proxy you control (the chart's own ingress) always overwrites `X-Forwarded-For` — same caveat as `DASHBOARD_TRUST_PROXY` in [Environment Variables](Environment-Variables) |
| `ingress.enabled` / `.className` / `.host` / `.tls.*` | Traefik, `viewer-api.example.com` | |
| `hpa.enabled` / `.minReplicas` / `.maxReplicas` | `true` / `1` / `5` | No single-replica constraint here — `public-api` has no server-side trigger dispatch, it's a stateless read/proxy layer over `core` |
| `externalSecrets.*` | `enabled: false` | Same pattern as the main chart, see below |

## External Secrets alternative

Both charts default to creating a plain Kubernetes `Secret` straight from
the `values.yaml` keys above. Set `externalSecrets.enabled: true` on either
chart to instead source every secret key from an `ExternalSecret`
(external-secrets.io) against OpenBao/Vault — point
`externalSecrets.secretStoreRef.name`/`.kind` at your `ClusterSecretStore`/
`SecretStore`, and `externalSecrets.remoteRefKey` at the KV path holding
all the keys as one JSON/KV object. When this is on, the plain `auth.*` /
`viewerAuth.*` / `core.serviceToken` values in `values.yaml` are never
read — the mandatory-value table above doesn't apply, your secret store's
contents are the source of truth instead.

Main chart's remote key set: `SECRETS_KEY`, `SERVICE_TOKEN`,
`CORE_WS_TOKEN`, `OVERLAYS_TOKEN`, `DASHBOARD_SESSION_SECRET`,
`CLIENT_SECRET`, `DATABASE_URL`, `REDIS_URL`. `public-api`'s:
`SERVICE_TOKEN`, `PUBLIC_API_SESSION_SECRET`, `TWITCH_VIEWER_CLIENT_ID`,
`TWITCH_VIEWER_CLIENT_SECRET`, `TWITCH_EXTENSION_SECRET`.
