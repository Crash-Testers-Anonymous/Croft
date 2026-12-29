# Helm Values Reference

Mandatory vs. optional `values.yaml` keys for both charts, and what each one
actually does at runtime — a companion to
[Environment Variables](environment-variables.md) (which covers the Docker
Compose `.env` side) and [Installation: Kubernetes](kubernetes.md)
(which covers the deploy steps). Source of truth if this drifts:
`helm/croft/values.yaml` + `helm/croft/templates/secrets.yaml` /
`_helpers.tpl`, and the equivalent files under `helm/croft-public-api/`.

"Mandatory" here means the chart's template **enforces** it with Helm's
`required` function — `helm install`/`upgrade` fails immediately with a
clear error if it's blank (unless `externalSecrets.enabled: true`, in which
case the value comes from your secret store instead and the in-chart
default is never checked — see [§ External Secrets](#external-secrets-alternative)
below).

## `helm/croft` (main stack)

### Mandatory

| Key | Backs | What it's for |
|---|---|---|
| `auth.secretsKey` | `SECRETS_KEY` | AES-256-GCM key encrypting every stored credential (OAuth tokens, integration secrets, TikTok session cookie) |
| `auth.serviceToken` | `SERVICE_TOKEN` | Bearer token every service's internal REST API requires — see [REST API Reference](../develop/rest-api.md) |
| `auth.coreWsToken` | `CORE_WS_TOKEN` | Token `core`'s WebSocket server requires for its `Auth` request — see [WebSocket API](../develop/websocket-api.md) |
| `auth.dashboardSessionSecret` | `DASHBOARD_SESSION_SECRET` | Encrypts the dashboard's session cookie |
| `auth.postgresPassword` | `POSTGRES_PASSWORD` | **Only required when `postgres.internal.enabled: true`** (the default) — the in-chart Postgres StatefulSet's password. Not required if you set `postgres.internal.enabled: false` and supply `postgres.externalDatabaseUrl` instead, since that URL carries its own credentials. |

Generate each secret value with `openssl rand -base64 32`, except the
Postgres password: the chart puts it into a connection URL as it is, so use
`openssl rand -hex 32` there. None of these have a working default — the
chart deliberately fails closed rather than deploying with an
empty/guessable secret.

### Optional (has a default, or blank is a valid "off" state)

| Key | Default | What it's for |
|---|---|---|
| `nameOverride` | `""` | Set to `streamtool` for an install made when the chart had that name |
| `theme.primary` / `.secondary` / `.accent` / `.dark` / `.background` | `""` | Your colours and background, see [Your own look](../features/theme.md) |
| `image.registry` | `ghcr.io/crash-testers-anonymous` | Where the images are. Change it only for [your own](kubernetes.md#your-own-images) |
| `image.tag` | `""` (falls back to `Chart.AppVersion`) | Pin a specific build instead of the chart's bundled version |
| `image.pullPolicy` | `IfNotPresent` | Set `Always` if you're iterating on `:latest` |
| `image.pullSecrets` | `[]` | Needed if `image.registry` requires auth |
| `namespace` | `croft` | Every resource goes into this namespace, whatever `--namespace` you give Helm |
| `ingress.enabled` / `.className` / `.host` / `.annotations` / `.tls.*` | Traefik on k3s, `croft.example.com`, cert-manager issuer `letsencrypt-prod` | `ingress.host` almost always needs changing |
| `ingress.overlaysHost` | `""` | Publishes the overlays service on a host name of its own, for OBS on a computer outside the cluster. Give it a DNS record; with TLS on, the certificate covers it too |
| `postgres.internal.enabled` | `true` | Set `false` + fill `postgres.externalDatabaseUrl` to use a managed/external Postgres instead of the in-chart StatefulSet |
| `postgres.internal.image` | `postgres:19-alpine` | |
| `postgres.internal.storage.size` / `.storageClass` | `8Gi` / cluster default | |
| `postgres.auth.database` / `.username` | `streamtool` / `streamtool` | For the in-chart Postgres |
| `redis.internal.enabled` | `true` | Set `false` + fill `redis.externalUrl` for an external Redis |
| `redis.internal.image` | `redis:8-alpine` | |
| `redis.internal.storage.size` / `.storageClass` | `2Gi` / cluster default | |
| `redis.internal.maxmemory` | `256mb` | Redis refuses new writes above this (`noeviction`) rather than dropping data |
| `ollama.url` | `http://ollama:11434` | Backend for the `ai` service — this chart does not deploy Ollama itself, point it at yours. The chart has no value for `AI_PROVIDER`, `AI_BASE_URL` or `AI_API_KEY`, which an OpenAI-compatible endpoint needs, see [AI Personas](../features/ai-personas.md) |
| `speech.url` / `.model` / `.apiKeySecret.name` / `.apiKeySecret.key` | `""` / `localai/whisper-1` / `""` / `api-key` | Your own speech-to-text server for live captions (OpenAI transcription API). Blank `url` turns captions off. The key comes from an existing Secret |
| `translation.model` / `.models` | `localai/qwen4:35b-a3b` / `""` | Model for chat and caption translation, and other models the dashboard may offer (comma-separated) |
| `flipt.url` / `.environment` / `.namespace` / `.updateInterval` / `.tokenSecret.*` | `""` / `production` / `croft` / `30` / no Secret | Feature flags for the `ai` service. Blank `url` leaves every flag at its default |
| `auth.oidc.realmUrl` / `.clientId` / `.clientSecret` | `""` | Optional generic OIDC SSO for the dashboard (any standards-compliant provider — Keycloak, Authentik, Auth0, Okta, Zitadel, etc.) — blank disables it entirely |
| `persistence.storageClass` | cluster default | Applies to all five PVCs below |
| `persistence.overlayUser.size` | `1Gi` | Custom user-overlay uploads (`overlays` service) |
| `persistence.sfx.size` | `2Gi` | TTS/SFX audio files (`tts` service) |
| `persistence.plugins.size` | `512Mi` | `core`'s `plugins/` volume — see [Plugins and SDK](../develop/plugins-and-sdk.md) for current status of what actually reads from it |
| `persistence.userIntegrations.size` | `512Mi` | `integrations`' own `user-integrations/` volume — a separate mount from `core`'s `plugins/` above, holding user-authored `type: "integration"` plugins only (see [Plugins and SDK](../develop/plugins-and-sdk.md)) |
| `persistence.clips.size` | `5Gi` | Locally-uploaded clip video files for the `clips` overlay (`overlays` service) — sized larger than sfx/overlayUser since video clips run considerably bigger than audio/overlay assets |
| `services.<name>.replicaCount` | `1` for every service | The chart **refuses to render** above 1 for every service except `dashboard`. Keep `dashboard` at 1 too: each pod makes its own session key, so a login on one pod is not valid on another |
| `services.<name>.port` | 4000–4007, `kick` 4009, `dashboard` 3000 | Fixed by the app, not meant to be changed |
| `services.<name>.pdb.enabled` | `true` | PodDisruptionBudget. With one replica it makes `kubectl drain` wait instead of evicting the only pod |
| `services.<name>.resources.*` | per-service defaults, heaviest on `core`/`tts`/`ai`/`dashboard` | Tune to your cluster |
| `services.integrations.oscUdpPort` | `9000` | Container port only: neither the chart's Service nor the ingress exposes it, so reaching the OSC listener from outside the pod needs your own Service |
| `hpa.core.enabled` / `.minReplicas` / `.maxReplicas` | `true` / `1` / `1`, hard-capped | The `core-hpa` template **refuses to render** above 1. Events arrive over a Redis Streams consumer group (see [Architecture](../develop/architecture.md)), so a second pod would take part of them away from the first, while queues and WebSocket clients live in one pod's memory |
| `hpa.tts.enabled` / `.minReplicas` / `.maxReplicas` | `false` / `1` / `1`, hard-capped | Same cap: the audio queue is in memory, so every extra pod would play everything again |
| `migrationJob.enabled` / `.backoffLimit` / `.resources` | `false` / `2` | Runs the database migrations in a Helm hook before each upgrade, and stops the upgrade if they fail. Not needed: `core` applies them when it starts |
| `prometheusRule.enabled` / `.additionalLabels` | `false` / `{}` | Alert rules for Prometheus Operator. Needs its CRDs in the cluster; set the label your `ruleSelector` expects |
| `externalSecrets.enabled` | `false` | See [§ External Secrets](#external-secrets-alternative) |

### What's actually wired into each service's env

Every service gets a common set (`croft.commonEnv` in `_helpers.tpl`):
`NODE_ENV=production`, `PORT`, `SECRETS_KEY`, `SERVICE_TOKEN`,
`DATABASE_URL`, `REDIS_URL`. On top of that:

| Service | Extra env vars | From |
|---|---|---|
| `core` | `CORE_WS_TOKEN`, `TWITCH_URL` (computed) | `auth.coreWsToken` |
| `dashboard` | `CORE_URL`, `AI_URL`, `INTEGRATIONS_URL`, `OVERLAYS_URL`, `TTS_URL`, `TIKTOK_URL` (computed), `DASHBOARD_PUBLIC_URL` and `OVERLAYS_PUBLIC_URL` (from the ingress hosts), `DASHBOARD_SESSION_SECRET`, `OVERLAYS_TOKEN`, `CORE_WS_TOKEN`, and `REALM_URL`/`CLIENT_ID`/`CLIENT_SECRET` **only if** `auth.oidc.realmUrl` is set | `ingress.*`, `auth.*` |
| `overlays` | `OVERLAYS_TOKEN`, `TWITCH_URL`, `TTS_URL` (computed) | `auth.overlaysToken` |
| `ai` | `OLLAMA_URL`, `TRANSLATE_MODEL`, and `TRANSLATE_MODELS`, `STT_*`, `FLIPT_*` when set | `ollama.url`, `translation.*`, `speech.*`, `flipt.*` |
| `integrations` | (none beyond common — plus the `osc-udp` container port) | |
| `twitch` / `youtube` / `kick` / `tiktok` / `tts` | common only | `kick` (default port 4009, see [Connecting Kick](../connect/kick.md)) has no OAuth env vars of its own either — same BYO-app-via-Dashboard model as `youtube` |

### Known gaps

**Observability**: none of the observability env vars (`LOG_LEVEL`,
`OTEL_*`, `PYROSCOPE_*`, `NEXT_PUBLIC_FARO_*`/`FARO_*` — see
[Environment Variables § Observability](environment-variables.md#observability)
and [Architecture § Observability](../develop/architecture.md#observability)) are
templated into this chart today — confirmed against `_helpers.tpl`'s
`croft.commonEnv` and every `templates/*-deployment.yaml`. Structured
logging still works (it's always on, defaulting to `LOG_LEVEL=info`
outside dev), but turning on OTel/Pyroscope/Faro on a Kubernetes
deployment currently means patching the chart yourself (add the vars to
`commonEnv`; the `NEXT_PUBLIC_FARO_*` ones are build arguments of the
`dashboard` image) rather
than setting a `values.yaml` key — this is a gap in the chart, not a
limitation of the underlying feature (Docker Compose already wires all of
it, see `docker-compose.yml`'s `x-common-env`).

## `helm/croft-public-api` (standalone viewer-facing API)

Independent chart, independent Secret, meant to run on a separate
host/cluster from the main stack — see
[Installation: Kubernetes](kubernetes.md).

### Mandatory

| Key | Backs | What it's for |
|---|---|---|
| `core.serviceToken` | `SERVICE_TOKEN` | Same `SERVICE_TOKEN` value as the main stack — this is how `public-api` authenticates *to* `core`'s REST API as a client (see [REST API Reference](../develop/rest-api.md)) |
| `viewerAuth.sessionSecret` | `PUBLIC_API_SESSION_SECRET` | Signs the viewer session cookie issued after Twitch OAuth login |

### Optional

| Key | Default | What it's for |
|---|---|---|
| `core.url` | `https://core.example.com` | **Must be set** to the main stack's real `core` URL, even though the chart doesn't `required`-enforce it — a placeholder default will simply fail every request |
| `image.registry` / `.repository` / `.tag` / `.pullPolicy` / `.pullSecrets` | `ghcr.io/crash-testers-anonymous`, `croft-public-api`, `""`, `IfNotPresent`, `[]` | The registry you push the image to |
| `namespace` | `croft-public-api` | Every resource goes into this namespace |
| `replicaCount` / `resources.*` / `service.port` | `1` / small / `4008` | |
| `viewerAuth.twitchClientId` / `.twitchClientSecret` | `""` | A **separate**, viewer-scoped (identity-only) Twitch Developer app — not the streamer's broadcaster app from the main stack. Blank means Twitch viewer login doesn't work, everything else still does. |
| `viewerAuth.twitchRedirectUri` | `https://viewer-api.example.com/auth/twitch/callback` | Must match what you register with the viewer Twitch app |
| `viewerAuth.twitchExtensionSecret` | `""` | Only needed once a Twitch Extension exists on top of this API |
| `viewerAuth.sessionTtlSeconds` | `604800` (7 days) | |
| `cors.allowedOrigins` | `["https://www.example.com"]` | Origins allowed to call this API directly from a browser — set to your real public frontend's origin(s) |
| `cors.allowTwitchExtensionFraming` | `true` | Allows embedding in a Twitch Extension iframe |
| `rateLimit.windowMs` / `.max` | `60000` / `60` | This is the one genuinely internet-facing surface in the whole project — tune deliberately, don't just raise it |
| `cacheTtlMs` | `20000` | |
| `trustProxy` | `true` | Only correct if a reverse proxy you control (the chart's own ingress) always overwrites `X-Forwarded-For` — same caveat as `DASHBOARD_TRUST_PROXY` in [Environment Variables](environment-variables.md) |
| `ingress.enabled` / `.className` / `.host` / `.annotations` / `.tls.*` | Traefik, `viewer-api.example.com` | |
| `hpa.enabled` / `.minReplicas` / `.maxReplicas` | `true` / `1` / `5` | No single-replica constraint here — `public-api` has no server-side trigger dispatch, it's a stateless read/proxy layer over `core` |
| `pdb.enabled` | `true` | At most one pod down at a time |
| `externalSecrets.*` | `enabled: false` | Same pattern as the main chart, see below |

## External Secrets alternative

Both charts default to creating a plain Kubernetes `Secret` straight from
the `values.yaml` keys above. Set `externalSecrets.enabled: true` on either
chart to instead source every secret key from an `ExternalSecret`
(external-secrets.io) against OpenBao/Vault — point
`externalSecrets.secretStoreRef.name`/`.kind` at your `ClusterSecretStore`/
`SecretStore`, and `externalSecrets.remoteRefKey` at the KV path holding
all the keys as one JSON/KV object. When this is on, the secret `auth.*` /
`viewerAuth.*` / `core.serviceToken` values in `values.yaml` are never
read — the mandatory-value table above doesn't apply, your secret store's
contents are the source of truth instead. `auth.oidc.realmUrl` and
`.clientId`, `viewerAuth.twitchRedirectUri` and `.sessionTtlSeconds` are not
secrets and still come from `values.yaml`.

In the main chart, `DATABASE_URL` and `REDIS_URL` come from the store too, so
`postgres.externalDatabaseUrl` and `redis.externalUrl` have no effect.

Main chart's remote key set: `SECRETS_KEY`, `SERVICE_TOKEN`,
`CORE_WS_TOKEN`, `OVERLAYS_TOKEN`, `DASHBOARD_SESSION_SECRET`,
`CLIENT_SECRET`, `DATABASE_URL`, `REDIS_URL`. `public-api`'s:
`SERVICE_TOKEN`, `PUBLIC_API_SESSION_SECRET`, `TWITCH_VIEWER_CLIENT_ID`,
`TWITCH_VIEWER_CLIENT_SECRET`, `TWITCH_EXTENSION_SECRET`.
