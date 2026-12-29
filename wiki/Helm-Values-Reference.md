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

Generate each secret value with `openssl rand -base64 32`, except the
Postgres password: the chart puts it into a connection URL as it is, so use
`openssl rand -hex 32` there. None of these have a working default — the
chart deliberately fails closed rather than deploying with an
empty/guessable secret.

Set `auth.overlaysToken` as well. The chart renders without it, but the
`overlays` service refuses to start in production without a token.

### Optional (has a default, or blank is a valid "off" state)

| Key | Default | What it's for |
|---|---|---|
| `image.registry` | the maintainer's private registry | **You must override this** for any deployment that isn't the maintainer's own. See [Installation: Kubernetes](Installation-Kubernetes). |
| `image.tag` | `""` (falls back to `Chart.AppVersion`) | Pin a specific build instead of the chart's bundled version |
| `image.pullPolicy` | `IfNotPresent` | Set `Always` if you're iterating on `:latest` |
| `image.pullSecrets` | `[]` | Needed if `image.registry` requires auth |
| `namespace` | `streamtool` | Every resource goes into this namespace, whatever `--namespace` you give Helm |
| `ingress.enabled` / `.className` / `.host` / `.annotations` / `.tls.*` | Traefik on k3s, `streamtool.example.com`, cert-manager issuer `letsencrypt-prod` | `ingress.host` almost always needs changing |
| `ingress.exposeOverlays` | `false` | Routes `/overlays` on the same host to the overlays service. Overlay pages also load files from the root (`/streamtool.js`, `/emotes.js`, ...), which this route does not cover, so give the overlays service its own hostname instead if OBS can't reach the ClusterIP Service |
| `postgres.internal.enabled` | `true` | Set `false` + fill `postgres.externalDatabaseUrl` to use a managed/external Postgres instead of the in-chart StatefulSet |
| `postgres.internal.image` | `postgres:19-alpine` | |
| `postgres.internal.storage.size` / `.storageClass` | `8Gi` / cluster default | |
| `postgres.auth.database` / `.username` | `streamtool` / `streamtool` | For the in-chart Postgres |
| `redis.internal.enabled` | `true` | Set `false` + fill `redis.externalUrl` for an external Redis |
| `redis.internal.image` | `redis:8-alpine` | |
| `redis.internal.storage.size` / `.storageClass` | `2Gi` / cluster default | |
| `redis.internal.maxmemory` | `256mb` | Redis refuses new writes above this (`noeviction`) rather than dropping data |
| `ollama.url` | `http://ollama:11434` | Backend for the `ai` service — this chart does not deploy Ollama itself, point it at yours. The chart has no value for `AI_PROVIDER`, `AI_BASE_URL` or `AI_API_KEY`, which an OpenAI-compatible endpoint needs, see [AI Personas](AI-Personas) |
| `speech.url` / `.model` / `.apiKeySecret.name` / `.apiKeySecret.key` | `""` / `localai/whisper-1` / `""` / `api-key` | Your own speech-to-text server for live captions (OpenAI transcription API). Blank `url` turns captions off. The key comes from an existing Secret |
| `translation.model` / `.models` | `localai/qwen4:35b-a3b` / `""` | Model for chat and caption translation, and other models the dashboard may offer (comma-separated) |
| `flipt.url` / `.environment` / `.namespace` / `.updateInterval` / `.tokenSecret.*` | `""` / `production` / `croft` / `30` / no Secret | Feature flags for the `ai` service. Blank `url` leaves every flag at its default |
| `auth.overlaysToken` | `""` | Not enforced by the chart, but `overlays` does not start without it. See [Overlays](Overlays). |
| `auth.oidc.realmUrl` / `.clientId` / `.clientSecret` | `""` | Optional generic OIDC SSO for the dashboard (any standards-compliant provider — Keycloak, Authentik, Auth0, Okta, Zitadel, etc.) — blank disables it entirely |
| `chatLogging.enabled` | `true` | Passed to every service as `CHAT_LOGGING_ENABLED`, which no service reads. Turn chat logging on or off on the dashboard's Settings page |
| `persistence.storageClass` | cluster default | Applies to all five PVCs below |
| `persistence.overlayUser.size` | `1Gi` | Custom user-overlay uploads (`overlays` service) |
| `persistence.sfx.size` | `2Gi` | TTS/SFX audio files (`tts` service) |
| `persistence.plugins.size` | `512Mi` | `core`'s `plugins/` volume — see [Plugins and SDK](Plugins-and-SDK) for current status of what actually reads from it |
| `persistence.userIntegrations.size` | `512Mi` | `integrations`' own `user-integrations/` volume — a separate mount from `core`'s `plugins/` above, holding user-authored `type: "integration"` plugins only (see [Plugins and SDK](Plugins-and-SDK)) |
| `persistence.clips.size` | `5Gi` | Locally-uploaded clip video files for the `clips` overlay (`overlays` service) — sized larger than sfx/overlayUser since video clips run considerably bigger than audio/overlay assets |
| `services.<name>.replicaCount` | `1` for every service | The chart **refuses to render** above 1 for every service except `dashboard`. Keep `dashboard` at 1 too: each pod makes its own session key, so a login on one pod is not valid on another |
| `services.<name>.port` | 4000–4007, `kick` 4009, `dashboard` 3000 | Fixed by the app, not meant to be changed |
| `services.<name>.pdb.enabled` | `true` | PodDisruptionBudget. With one replica it makes `kubectl drain` wait instead of evicting the only pod |
| `services.<name>.resources.*` | per-service defaults, heaviest on `core`/`tts`/`ai`/`dashboard` | Tune to your cluster |
| `services.integrations.oscUdpPort` | `9000` | Container port only: neither the chart's Service nor the ingress exposes it, so reaching the OSC listener from outside the pod needs your own Service |
| `hpa.core.enabled` / `.minReplicas` / `.maxReplicas` | `true` / `1` / `1`, hard-capped | The `core-hpa` template **refuses to render** above 1. Events arrive over a Redis Streams consumer group (see [Architecture](Architecture)), so a second pod would take part of them away from the first, while queues and WebSocket clients live in one pod's memory |
| `hpa.tts.enabled` / `.minReplicas` / `.maxReplicas` | `false` / `1` / `1`, hard-capped | Same cap: the audio queue is in memory, so every extra pod would play everything again |
| `migrationJob.enabled` / `.backoffLimit` / `.resources` | `false` / `2` | Runs the database migrations in a Helm hook before the upgrade. Not needed: `core` applies them when it starts. Leave it off for a first install, because the hook runs before the Secret and the in-chart Postgres exist |
| `prometheusRule.enabled` / `.additionalLabels` | `false` / `{}` | Alert rules for Prometheus Operator. Needs its CRDs in the cluster; set the label your `ruleSelector` expects |
| `externalSecrets.enabled` | `false` | See [§ External Secrets](#external-secrets-alternative) |

### What's actually wired into each service's env

Every service gets a common set (`streamtool.commonEnv` in `_helpers.tpl`):
`NODE_ENV=production`, `PORT`, `SECRETS_KEY`, `SERVICE_TOKEN`,
`DATABASE_URL`, `REDIS_URL`, `CHAT_LOGGING_ENABLED`. On top of that:

| Service | Extra env vars | From |
|---|---|---|
| `core` | `CORE_WS_TOKEN`, `TWITCH_URL` (computed) | `auth.coreWsToken` |
| `dashboard` | `CORE_URL`, `AI_URL`, `INTEGRATIONS_URL` (computed), `DASHBOARD_SESSION_SECRET`, and `REALM_URL`/`CLIENT_ID`/`CLIENT_SECRET` **only if** `auth.oidc.realmUrl` is set | `auth.dashboardSessionSecret`, `auth.oidc.*` |
| `overlays` | `OVERLAYS_TOKEN`, `TWITCH_URL`, `TTS_URL` (computed) | `auth.overlaysToken` |
| `ai` | `OLLAMA_URL`, `TRANSLATE_MODEL`, and `TRANSLATE_MODELS`, `STT_*`, `FLIPT_*` when set | `ollama.url`, `translation.*`, `speech.*`, `flipt.*` |
| `integrations` | (none beyond common — plus the `osc-udp` container port) | |
| `twitch` / `youtube` / `kick` / `tiktok` / `tts` | common only | `kick` (default port 4009, see [Connecting Kick](Connecting-Kick)) has no OAuth env vars of its own either — same BYO-app-via-Dashboard model as `youtube` |

### Known gaps

**Observability**: none of the observability env vars (`LOG_LEVEL`,
`OTEL_*`, `PYROSCOPE_*`, `NEXT_PUBLIC_FARO_*`/`FARO_*` — see
[Environment Variables § Observability](Environment-Variables#observability)
and [Architecture § Observability](Architecture#observability)) are
templated into this chart today — confirmed against `_helpers.tpl`'s
`streamtool.commonEnv` and every `templates/*-deployment.yaml`. Structured
logging still works (it's always on, defaulting to `LOG_LEVEL=info`
outside dev), but turning on OTel/Pyroscope/Faro on a Kubernetes
deployment currently means patching the chart yourself (add the vars to
`commonEnv`; the `NEXT_PUBLIC_FARO_*` ones are build arguments of the
`dashboard` image) rather
than setting a `values.yaml` key — this is a gap in the chart, not a
limitation of the underlying feature (Docker Compose already wires all of
it, see `docker-compose.yml`'s `x-common-env`).

**Dashboard**: `dashboard-deployment.yaml` does not set these variables, so
set them yourself:

| Variable | Without it |
|---|---|
| `DASHBOARD_PUBLIC_URL` | OAuth redirect URIs are built from the request as `http://<host>`, which does not match an `https` ingress |
| `OVERLAYS_URL`, `TTS_URL`, `TIKTOK_URL` | The defaults (`http://overlays:4007`, `http://tts:4005`, `http://tiktok:4003`) are not the chart's Service names, so the Overlays and TTS pages fail and TikTok shows no live status |
| `OVERLAYS_TOKEN` | Overlay changes are refused, and browser source links carry no token |
| `OVERLAYS_PUBLIC_URL` | Browser source links point to `localhost` |
| `CORE_WS_TOKEN` | "Recent activity" on the Overview page does not update live |

Work around it today with `kubectl set env` after install, or patch the
chart:

```bash
kubectl set env -n streamtool deployment/<release>-dashboard \
  DASHBOARD_PUBLIC_URL=https://<ingress.host> \
  OVERLAYS_URL=http://<release>-overlays:4007 \
  TTS_URL=http://<release>-tts:4005 \
  TIKTOK_URL=http://<release>-tiktok:4003 \
  OVERLAYS_PUBLIC_URL=https://<your overlays host> \
  OVERLAYS_TOKEN=<same as auth.overlaysToken> \
  CORE_WS_TOKEN=<same as auth.coreWsToken>
```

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
| `image.registry` / `.repository` / `.tag` / `.pullPolicy` / `.pullSecrets` | the maintainer's private registry, `streamtool-public-api`, `""`, `IfNotPresent`, `[]` | Same override note as the main chart |
| `namespace` | `streamtool-public-api` | Every resource goes into this namespace |
| `replicaCount` / `resources.*` / `service.port` | `1` / small / `4008` | |
| `viewerAuth.twitchClientId` / `.twitchClientSecret` | `""` | A **separate**, viewer-scoped (identity-only) Twitch Developer app — not the streamer's broadcaster app from the main stack. Blank means Twitch viewer login doesn't work, everything else still does. |
| `viewerAuth.twitchRedirectUri` | `https://viewer-api.example.com/auth/twitch/callback` | Must match what you register with the viewer Twitch app |
| `viewerAuth.twitchExtensionSecret` | `""` | Only needed once a Twitch Extension exists on top of this API |
| `viewerAuth.sessionTtlSeconds` | `604800` (7 days) | |
| `cors.allowedOrigins` | `["https://www.example.com"]` | Origins allowed to call this API directly from a browser — set to your real public frontend's origin(s) |
| `cors.allowTwitchExtensionFraming` | `true` | Allows embedding in a Twitch Extension iframe |
| `rateLimit.windowMs` / `.max` | `60000` / `60` | This is the one genuinely internet-facing surface in the whole project — tune deliberately, don't just raise it |
| `cacheTtlMs` | `20000` | |
| `trustProxy` | `true` | Only correct if a reverse proxy you control (the chart's own ingress) always overwrites `X-Forwarded-For` — same caveat as `DASHBOARD_TRUST_PROXY` in [Environment Variables](Environment-Variables) |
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
`postgres.externalDatabaseUrl` and `redis.externalUrl` have no effect. The
`ExternalSecret` does not fetch `POSTGRES_PASSWORD`, which the in-chart
Postgres needs: use an external Postgres with
`postgres.internal.enabled: false`.

Main chart's remote key set: `SECRETS_KEY`, `SERVICE_TOKEN`,
`CORE_WS_TOKEN`, `OVERLAYS_TOKEN`, `DASHBOARD_SESSION_SECRET`,
`CLIENT_SECRET`, `DATABASE_URL`, `REDIS_URL`. `public-api`'s:
`SERVICE_TOKEN`, `PUBLIC_API_SESSION_SECRET`, `TWITCH_VIEWER_CLIENT_ID`,
`TWITCH_VIEWER_CLIENT_SECRET`, `TWITCH_EXTENSION_SECRET`.
