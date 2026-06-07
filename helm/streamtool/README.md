# streamtool

![Version: 0.1.0](https://img.shields.io/badge/Version-0.1.0-informational?style=flat-square) ![Type: application](https://img.shields.io/badge/Type-application-informational?style=flat-square) ![AppVersion: 0.1.2](https://img.shields.io/badge/AppVersion-0.1.2-informational?style=flat-square)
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
  separately-installed `streamtool-public-api` chart are stateless and are
  not subject to this limit.
- **Postgres and Redis ship as in-chart StatefulSets, not via an operator.**
  This is a reasonable default for a single self-hosted install, but it's a
  single point of failure with no automated failover/backup story built in.
  For a "thousands of streamers" scale target, point `postgres.internal.enabled`
  / `redis.internal.enabled` at `false` and supply an externally-managed
  database (e.g. CloudNativePG) instead — see `postgres.externalDatabaseUrl`
  / `redis.externalUrl`.

## Values

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| auth.coreWsToken | string | `""` |  |
| auth.dashboardSessionSecret | string | `""` |  |
| auth.keycloak.clientId | string | `""` |  |
| auth.keycloak.clientSecret | string | `""` |  |
| auth.keycloak.realmUrl | string | `""` |  |
| auth.overlaysToken | string | `""` |  |
| auth.postgresPassword | string | `""` |  |
| auth.secretsKey | string | `""` |  |
| auth.serviceToken | string | `""` |  |
| chatLogging.enabled | bool | `true` |  |
| externalSecrets.enabled | bool | `false` |  |
| externalSecrets.refreshInterval | string | `"1h"` |  |
| externalSecrets.remoteRefKey | string | `"streamtool/production"` |  |
| externalSecrets.secretStoreRef.kind | string | `"ClusterSecretStore"` |  |
| externalSecrets.secretStoreRef.name | string | `"openbao-backend"` |  |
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
| image.registry | string | `"git.example.com/library"` |  |
| image.tag | string | `""` |  |
| ingress.annotations."cert-manager.io/cluster-issuer" | string | `"letsencrypt-prod"` |  |
| ingress.className | string | `"traefik"` |  |
| ingress.enabled | bool | `true` |  |
| ingress.exposeOverlays | bool | `false` |  |
| ingress.host | string | `"streamtool.example.com"` |  |
| ingress.tls.enabled | bool | `true` |  |
| ingress.tls.secretName | string | `"streamtool-tls"` |  |
| migrationJob.backoffLimit | int | `2` |  |
| migrationJob.enabled | bool | `false` |  |
| migrationJob.resources.limits.cpu | string | `"500m"` |  |
| migrationJob.resources.limits.memory | string | `"256Mi"` |  |
| migrationJob.resources.requests.cpu | string | `"100m"` |  |
| migrationJob.resources.requests.memory | string | `"128Mi"` |  |
| namespace | string | `"streamtool"` |  |
| ollama.url | string | `"http://ollama:11434"` |  |
| persistence.overlayUser.size | string | `"1Gi"` |  |
| persistence.plugins.size | string | `"512Mi"` |  |
| persistence.sfx.size | string | `"2Gi"` |  |
| persistence.storageClass | string | `""` |  |
| postgres.auth.database | string | `"streamtool"` |  |
| postgres.auth.username | string | `"streamtool"` |  |
| postgres.externalDatabaseUrl | string | `""` |  |
| postgres.internal.enabled | bool | `true` |  |
| postgres.internal.image | string | `"postgres:16-alpine"` |  |
| postgres.internal.storage.size | string | `"8Gi"` |  |
| postgres.internal.storage.storageClass | string | `""` |  |
| redis.externalUrl | string | `""` |  |
| redis.internal.enabled | bool | `true` |  |
| redis.internal.image | string | `"redis:7-alpine"` |  |
| redis.internal.storage.size | string | `"2Gi"` |  |
| redis.internal.storage.storageClass | string | `""` |  |
| services.ai.port | int | `4006` |  |
| services.ai.replicaCount | int | `1` |  |
| services.ai.resources.limits.cpu | string | `"1000m"` |  |
| services.ai.resources.limits.memory | string | `"1Gi"` |  |
| services.ai.resources.requests.cpu | string | `"100m"` |  |
| services.ai.resources.requests.memory | string | `"256Mi"` |  |
| services.core.port | int | `4000` |  |
| services.core.replicaCount | int | `1` |  |
| services.core.resources.limits.cpu | string | `"1000m"` |  |
| services.core.resources.limits.memory | string | `"512Mi"` |  |
| services.core.resources.requests.cpu | string | `"100m"` |  |
| services.core.resources.requests.memory | string | `"128Mi"` |  |
| services.dashboard.port | int | `3000` |  |
| services.dashboard.replicaCount | int | `1` |  |
| services.dashboard.resources.limits.cpu | string | `"1000m"` |  |
| services.dashboard.resources.limits.memory | string | `"512Mi"` |  |
| services.dashboard.resources.requests.cpu | string | `"100m"` |  |
| services.dashboard.resources.requests.memory | string | `"128Mi"` |  |
| services.integrations.oscUdpPort | int | `9000` |  |
| services.integrations.port | int | `4004` |  |
| services.integrations.replicaCount | int | `1` |  |
| services.integrations.resources.limits.cpu | string | `"500m"` |  |
| services.integrations.resources.limits.memory | string | `"256Mi"` |  |
| services.integrations.resources.requests.cpu | string | `"50m"` |  |
| services.integrations.resources.requests.memory | string | `"96Mi"` |  |
| services.overlays.port | int | `4007` |  |
| services.overlays.replicaCount | int | `1` |  |
| services.overlays.resources.limits.cpu | string | `"500m"` |  |
| services.overlays.resources.limits.memory | string | `"256Mi"` |  |
| services.overlays.resources.requests.cpu | string | `"50m"` |  |
| services.overlays.resources.requests.memory | string | `"96Mi"` |  |
| services.tiktok.port | int | `4003` |  |
| services.tiktok.replicaCount | int | `1` |  |
| services.tiktok.resources.limits.cpu | string | `"500m"` |  |
| services.tiktok.resources.limits.memory | string | `"256Mi"` |  |
| services.tiktok.resources.requests.cpu | string | `"50m"` |  |
| services.tiktok.resources.requests.memory | string | `"96Mi"` |  |
| services.tts.port | int | `4005` |  |
| services.tts.replicaCount | int | `1` |  |
| services.tts.resources.limits.cpu | string | `"1000m"` |  |
| services.tts.resources.limits.memory | string | `"512Mi"` |  |
| services.tts.resources.requests.cpu | string | `"100m"` |  |
| services.tts.resources.requests.memory | string | `"128Mi"` |  |
| services.twitch.port | int | `4001` |  |
| services.twitch.replicaCount | int | `1` |  |
| services.twitch.resources.limits.cpu | string | `"500m"` |  |
| services.twitch.resources.limits.memory | string | `"256Mi"` |  |
| services.twitch.resources.requests.cpu | string | `"50m"` |  |
| services.twitch.resources.requests.memory | string | `"96Mi"` |  |
| services.youtube.port | int | `4002` |  |
| services.youtube.replicaCount | int | `1` |  |
| services.youtube.resources.limits.cpu | string | `"500m"` |  |
| services.youtube.resources.limits.memory | string | `"256Mi"` |  |
| services.youtube.resources.requests.cpu | string | `"50m"` |  |
| services.youtube.resources.requests.memory | string | `"96Mi"` |  |
