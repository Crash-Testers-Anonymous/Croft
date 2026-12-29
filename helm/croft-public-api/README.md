# croft-public-api

![Version: 0.0.0](https://img.shields.io/badge/Version-0.0.0-informational?style=flat-square) ![Type: application](https://img.shields.io/badge/Type-application-informational?style=flat-square) ![AppVersion: latest](https://img.shields.io/badge/AppVersion-latest-informational?style=flat-square)
Standalone viewer-facing points/leaderboard/song-request API — deployable on a separate host/cluster from the main croft stack.

## Operational notes

- **PodDisruptionBudget and node drains.** This chart's Deployment ships with
  a PDB (`pdb.enabled`, default `true`, `maxUnavailable: 1`). At
  `replicaCount: 1` (the default, before `hpa` has scaled anything up), that
  PDB means the eviction API will refuse to evict the single pod: running
  `kubectl drain` on the node hosting it will **stall** rather than
  proceeding, because evicting the only replica would drop available
  replicas below what the budget allows. This is intentional — it's a
  visible stop sign rather than a silent mid-drain outage — but it does mean
  an operator draining a node needs to either wait for `hpa` to have scaled
  this past 1 replica first, or explicitly `kubectl delete pdb
  <release>-public-api` (or set `pdb.enabled: false` and upgrade) to
  unblock the drain, accepting the resulting brief outage of this API.
  Once `hpa` has scaled replicas above 1, `maxUnavailable: 1` degrades
  normally and drains proceed one pod at a time without operator
  intervention.

## Values

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| cacheTtlMs | int | `20000` |  |
| core.serviceToken | string | `""` |  |
| core.url | string | `"https://core.example.com"` |  |
| cors.allowTwitchExtensionFraming | bool | `true` |  |
| cors.allowedOrigins[0] | string | `"https://www.example.com"` |  |
| externalSecrets.enabled | bool | `false` |  |
| externalSecrets.refreshInterval | string | `"1h"` |  |
| externalSecrets.remoteRefKey | string | `"croft/public-api"` |  |
| externalSecrets.secretStoreRef.kind | string | `"ClusterSecretStore"` |  |
| externalSecrets.secretStoreRef.name | string | `"openbao-backend"` |  |
| hpa.enabled | bool | `true` |  |
| hpa.maxReplicas | int | `5` |  |
| hpa.minReplicas | int | `1` |  |
| hpa.targetCPUUtilizationPercentage | int | `75` |  |
| image.pullPolicy | string | `"IfNotPresent"` |  |
| image.pullSecrets | list | `[]` |  |
| image.registry | string | `"ghcr.io/crash-testers-anonymous"` |  |
| image.repository | string | `"croft-public-api"` |  |
| image.tag | string | `""` |  |
| ingress.annotations."cert-manager.io/cluster-issuer" | string | `"letsencrypt-prod"` |  |
| ingress.className | string | `"traefik"` |  |
| ingress.enabled | bool | `true` |  |
| ingress.host | string | `"viewer-api.example.com"` |  |
| ingress.tls.enabled | bool | `true` |  |
| ingress.tls.secretName | string | `"croft-public-api-tls"` |  |
| namespace | string | `"croft-public-api"` |  |
| pdb.enabled | bool | `true` |  |
| rateLimit.max | int | `60` |  |
| rateLimit.windowMs | int | `60000` |  |
| replicaCount | int | `1` |  |
| resources.limits.cpu | string | `"500m"` |  |
| resources.limits.memory | string | `"256Mi"` |  |
| resources.requests.cpu | string | `"50m"` |  |
| resources.requests.memory | string | `"96Mi"` |  |
| service.port | int | `4008` |  |
| theme.accent | string | `""` |  |
| theme.dark | string | `""` |  |
| theme.primary | string | `""` |  |
| theme.secondary | string | `""` |  |
| trustProxy | bool | `true` |  |
| viewerAuth.sessionSecret | string | `""` |  |
| viewerAuth.sessionTtlSeconds | int | `604800` |  |
| viewerAuth.twitchClientId | string | `""` |  |
| viewerAuth.twitchClientSecret | string | `""` |  |
| viewerAuth.twitchExtensionSecret | string | `""` |  |
| viewerAuth.twitchRedirectUri | string | `"https://viewer-api.example.com/auth/twitch/callback"` |  |
