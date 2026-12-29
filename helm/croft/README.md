# croft

![Version: 0.0.0](https://img.shields.io/badge/Version-0.0.0-informational?style=flat-square) ![Type: application](https://img.shields.io/badge/Type-application-informational?style=flat-square) ![AppVersion: latest](https://img.shields.io/badge/AppVersion-latest-informational?style=flat-square)
Self-hosted streaming bot stack — core, platform connectors, TTS, AI personas, overlays, and dashboard.

## Limitations

- **No service in this chart can run more than one replica.** `core`,
  `twitch`, `youtube`, `tiktok`, `integrations`, `tts`, `ai`, and `overlays`
  all subscribe to the shared Redis `PUBLISH`/`PSUBSCRIBE` fan-out (no
  consumer groups) and/or own some other single-instance de-dup
  responsibility — `core`'s scheduler loops have no leader election, `tts`
  has a process-local audio queue, `overlays` accumulates the tip-cup total
  in-process. Every `services.<name>.replicaCount` defaults to (and every
  `*-deployment.yaml` template fails the render above) 1; `hpa.core` and
  `hpa.tts` are similarly capped, and `hpa.tts.enabled` defaults to `false`.
  `core`'s scheduler additionally holds a Postgres advisory lock per tick as
  defense in depth in case that guard is ever bypassed (manual `kubectl
  scale`, non-Helm deployment, two local dev instances). `dashboard` and the
  separately-installed `croft-public-api` chart are stateless and are
  not subject to this limit.
- **Postgres and Redis ship as in-chart StatefulSets, not via an operator.**
  This is a reasonable default for a single self-hosted install, but it's a
  single point of failure with no automated failover/backup story built in.
  For a "thousands of streamers" scale target, point `postgres.internal.enabled`
  / `redis.internal.enabled` at `false` and supply an externally-managed
  database (e.g. CloudNativePG) instead — see `postgres.externalDatabaseUrl`
  / `redis.externalUrl`.
- **PodDisruptionBudgets will stall `kubectl drain` on nodes hosting these
  single-replica pods.** Every `services.<name>.pdb.enabled` (default
  `true`, including `postgres`/`redis`) ships a PDB. For everything except
  `dashboard`, that PDB uses `minAvailable: 1` — and since `core`, `twitch`,
  `youtube`, `tiktok`, `integrations`, `tts`, `ai`, and `overlays` (plus the
  in-chart Postgres/Redis StatefulSets) are all single-replica **by design**,
  not just by default (see the first bullet above), `minAvailable: 1` means
  the Kubernetes eviction API will **refuse to evict the only pod of any of
  these services** — running `kubectl drain` on a node hosting one of them
  will hang rather than proceed. This is intentional: it converts what would
  otherwise be a silent, unannounced outage (an operator draining a node for
  routine maintenance accidentally killing the only copy of `core`'s
  in-memory scheduler state, or the only Postgres instance) into a visible
  stop sign that requires a deliberate decision. To actually drain a node
  hosting one of these pods, an operator must either:
  - `kubectl delete pdb <release>-<service>` (or `helm upgrade` with
    `services.<service>.pdb.enabled=false`) to explicitly accept the
    resulting downtime for that one service and let the drain proceed, or
  - schedule a maintenance window, accept that the affected service(s) will
    be briefly unavailable, and drain anyway using the same PDB-deletion
    step above.
  `dashboard` is the one exception: it's stateless, nothing hard-caps its
  replica count, and its PDB uses `maxUnavailable: 1` instead, which
  degrades correctly if it's ever scaled past one replica (unlike the
  services above, which will keep blocking evictions even if manually scaled
  up, since `guardSingleReplica` prevents that from happening via Helm in
  the first place). Note that PDBs only govern *voluntary* disruption
  (drains, evictions) — they do nothing for a node dying outright, an
  OOM-kill, or a crash; those still just take the pod down immediately.

## Values

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| auth.coreWsToken | string | `""` |  |
| auth.dashboardSessionSecret | string | `""` |  |
| auth.oidc.clientId | string | `""` |  |
| auth.oidc.clientSecret | string | `""` |  |
| auth.oidc.realmUrl | string | `""` |  |
| auth.overlaysToken | string | `""` |  |
| auth.postgresPassword | string | `""` |  |
| auth.secretsKey | string | `""` |  |
| auth.serviceToken | string | `""` |  |
| externalSecrets.enabled | bool | `false` |  |
| externalSecrets.refreshInterval | string | `"1h"` |  |
| externalSecrets.remoteRefKey | string | `"croft/production"` |  |
| externalSecrets.secretStoreRef.kind | string | `"ClusterSecretStore"` |  |
| externalSecrets.secretStoreRef.name | string | `"openbao-backend"` |  |
| flipt.environment | string | `"production"` |  |
| flipt.namespace | string | `"croft"` |  |
| flipt.tokenSecret.key | string | `"production"` |  |
| flipt.tokenSecret.name | string | `""` |  |
| flipt.updateInterval | int | `30` |  |
| flipt.url | string | `""` |  |
| hpa.core.enabled | bool | `true` |  |
| hpa.core.maxReplicas | int | `1` |  |
| hpa.core.minReplicas | int | `1` |  |
| hpa.core.targetCPUUtilizationPercentage | int | `75` |  |
| hpa.tts.enabled | bool | `false` |  |
| hpa.tts.maxReplicas | int | `1` |  |
| hpa.tts.minReplicas | int | `1` |  |
| hpa.tts.targetCPUUtilizationPercentage | int | `75` |  |
| image.pullPolicy | string | `"IfNotPresent"` |  |
| image.pullSecrets | list | `[]` |  |
| image.registry | string | `"ghcr.io/crash-testers-anonymous"` |  |
| image.tag | string | `""` |  |
| ingress.annotations."cert-manager.io/cluster-issuer" | string | `"letsencrypt-prod"` |  |
| ingress.className | string | `"traefik"` |  |
| ingress.enabled | bool | `true` |  |
| ingress.host | string | `"croft.example.com"` |  |
| ingress.overlaysHost | string | `""` |  |
| ingress.tls.enabled | bool | `true` |  |
| ingress.tls.secretName | string | `"croft-tls"` |  |
| migrationJob.backoffLimit | int | `2` |  |
| migrationJob.enabled | bool | `false` |  |
| migrationJob.resources.limits.cpu | string | `"500m"` |  |
| migrationJob.resources.limits.memory | string | `"256Mi"` |  |
| migrationJob.resources.requests.cpu | string | `"100m"` |  |
| migrationJob.resources.requests.memory | string | `"128Mi"` |  |
| nameOverride | string | `""` |  |
| namespace | string | `"croft"` |  |
| ollama.url | string | `"http://ollama:11434"` |  |
| persistence.clips.size | string | `"5Gi"` |  |
| persistence.overlayUser.size | string | `"1Gi"` |  |
| persistence.plugins.size | string | `"512Mi"` |  |
| persistence.sfx.size | string | `"2Gi"` |  |
| persistence.storageClass | string | `""` |  |
| persistence.userIntegrations.size | string | `"512Mi"` |  |
| postgres.auth.database | string | `"streamtool"` |  |
| postgres.auth.username | string | `"streamtool"` |  |
| postgres.externalDatabaseUrl | string | `""` |  |
| postgres.internal.enabled | bool | `true` |  |
| postgres.internal.image | string | `"postgres:19-alpine"` |  |
| postgres.internal.storage.size | string | `"8Gi"` |  |
| postgres.internal.storage.storageClass | string | `""` |  |
| prometheusRule.additionalLabels | object | `{}` |  |
| prometheusRule.enabled | bool | `false` |  |
| redis.externalUrl | string | `""` |  |
| redis.internal.enabled | bool | `true` |  |
| redis.internal.image | string | `"redis:8-alpine"` |  |
| redis.internal.maxmemory | string | `"256mb"` |  |
| redis.internal.storage.size | string | `"2Gi"` |  |
| redis.internal.storage.storageClass | string | `""` |  |
| services.ai.pdb.enabled | bool | `true` |  |
| services.ai.port | int | `4006` |  |
| services.ai.replicaCount | int | `1` |  |
| services.ai.resources.limits.cpu | string | `"1000m"` |  |
| services.ai.resources.limits.memory | string | `"1Gi"` |  |
| services.ai.resources.requests.cpu | string | `"100m"` |  |
| services.ai.resources.requests.memory | string | `"256Mi"` |  |
| services.core.pdb.enabled | bool | `true` |  |
| services.core.port | int | `4000` |  |
| services.core.replicaCount | int | `1` |  |
| services.core.resources.limits.cpu | string | `"1000m"` |  |
| services.core.resources.limits.memory | string | `"512Mi"` |  |
| services.core.resources.requests.cpu | string | `"100m"` |  |
| services.core.resources.requests.memory | string | `"128Mi"` |  |
| services.dashboard.pdb.enabled | bool | `true` |  |
| services.dashboard.port | int | `3000` |  |
| services.dashboard.replicaCount | int | `1` |  |
| services.dashboard.resources.limits.cpu | string | `"1000m"` |  |
| services.dashboard.resources.limits.memory | string | `"512Mi"` |  |
| services.dashboard.resources.requests.cpu | string | `"100m"` |  |
| services.dashboard.resources.requests.memory | string | `"128Mi"` |  |
| services.integrations.oscUdpPort | int | `9000` |  |
| services.integrations.pdb.enabled | bool | `true` |  |
| services.integrations.port | int | `4004` |  |
| services.integrations.replicaCount | int | `1` |  |
| services.integrations.resources.limits.cpu | string | `"500m"` |  |
| services.integrations.resources.limits.memory | string | `"256Mi"` |  |
| services.integrations.resources.requests.cpu | string | `"50m"` |  |
| services.integrations.resources.requests.memory | string | `"96Mi"` |  |
| services.kick.pdb.enabled | bool | `true` |  |
| services.kick.port | int | `4009` |  |
| services.kick.replicaCount | int | `1` |  |
| services.kick.resources.limits.cpu | string | `"500m"` |  |
| services.kick.resources.limits.memory | string | `"256Mi"` |  |
| services.kick.resources.requests.cpu | string | `"50m"` |  |
| services.kick.resources.requests.memory | string | `"96Mi"` |  |
| services.overlays.pdb.enabled | bool | `true` |  |
| services.overlays.port | int | `4007` |  |
| services.overlays.replicaCount | int | `1` |  |
| services.overlays.resources.limits.cpu | string | `"500m"` |  |
| services.overlays.resources.limits.memory | string | `"256Mi"` |  |
| services.overlays.resources.requests.cpu | string | `"50m"` |  |
| services.overlays.resources.requests.memory | string | `"96Mi"` |  |
| services.tiktok.pdb.enabled | bool | `true` |  |
| services.tiktok.port | int | `4003` |  |
| services.tiktok.replicaCount | int | `1` |  |
| services.tiktok.resources.limits.cpu | string | `"500m"` |  |
| services.tiktok.resources.limits.memory | string | `"256Mi"` |  |
| services.tiktok.resources.requests.cpu | string | `"50m"` |  |
| services.tiktok.resources.requests.memory | string | `"96Mi"` |  |
| services.tts.pdb.enabled | bool | `true` |  |
| services.tts.port | int | `4005` |  |
| services.tts.replicaCount | int | `1` |  |
| services.tts.resources.limits.cpu | string | `"1000m"` |  |
| services.tts.resources.limits.memory | string | `"512Mi"` |  |
| services.tts.resources.requests.cpu | string | `"100m"` |  |
| services.tts.resources.requests.memory | string | `"128Mi"` |  |
| services.twitch.pdb.enabled | bool | `true` |  |
| services.twitch.port | int | `4001` |  |
| services.twitch.replicaCount | int | `1` |  |
| services.twitch.resources.limits.cpu | string | `"500m"` |  |
| services.twitch.resources.limits.memory | string | `"256Mi"` |  |
| services.twitch.resources.requests.cpu | string | `"50m"` |  |
| services.twitch.resources.requests.memory | string | `"96Mi"` |  |
| services.youtube.pdb.enabled | bool | `true` |  |
| services.youtube.port | int | `4002` |  |
| services.youtube.replicaCount | int | `1` |  |
| services.youtube.resources.limits.cpu | string | `"500m"` |  |
| services.youtube.resources.limits.memory | string | `"256Mi"` |  |
| services.youtube.resources.requests.cpu | string | `"50m"` |  |
| services.youtube.resources.requests.memory | string | `"96Mi"` |  |
| speech | object | `{"apiKeySecret":{"key":"api-key","name":""},"model":"localai/whisper-1","url":""}` | Self-hosted speech-to-text for live captions (OpenAI transcription API). Empty url = off; the audio never goes to the AI chat endpoint unless it is named here. |
| theme.accent | string | `""` |  |
| theme.background | string | `""` |  |
| theme.dark | string | `""` |  |
| theme.primary | string | `""` |  |
| theme.secondary | string | `""` |  |
| translation | object | `{"model":"localai/qwen4:35b-a3b","models":""}` | Models for chat and caption translation. model is the default, models the other choices the dashboard may offer (comma-separated). Keep them local: chat and speech go to them. |
