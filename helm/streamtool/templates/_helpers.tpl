{{/*
Chart base name.
*/}}
{{- define "streamtool.name" -}}
{{- .Chart.Name -}}
{{- end -}}

{{/*
Per-service resource name, e.g. "streamtool-core" (release-name-scoped so
multiple installs in one namespace don't collide). Expects .service.
*/}}
{{- define "streamtool.fullname" -}}
{{- printf "%s-%s" .Release.Name .service -}}
{{- end -}}

{{/*
Common labels, plus the per-service "app.kubernetes.io/component" — expects
.service in context (set via `include "streamtool.fullname" (dict "service" "core" "Chart" .Chart ...)`
is awkward, so callers instead do `$ctx := merge (dict "service" "core") .` and pass $ctx).
*/}}
{{- define "streamtool.labels" -}}
app.kubernetes.io/name: {{ include "streamtool.name" . }}
app.kubernetes.io/component: {{ .service }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "streamtool.selectorLabels" -}}
app.kubernetes.io/name: {{ include "streamtool.name" . }}
app.kubernetes.io/component: {{ .service }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Fully-qualified image reference for a service. Expects .service in context.
*/}}
{{- define "streamtool.image" -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion -}}
{{- $registry := required "image.registry is required: build and push the images to a registry of your own" .Values.image.registry -}}
{{- printf "%s/streamtool-%s:%s" $registry .service $tag -}}
{{- end -}}

{{/*
Name of the Secret holding shared credentials — either the chart-managed
Secret or the ExternalSecret's target Secret, both use the same name.
*/}}
{{- define "streamtool.secretName" -}}
{{- printf "%s-secrets" (include "streamtool.name" .) -}}
{{- end -}}

{{/*
Env vars every backend service needs: SECRETS_KEY, SERVICE_TOKEN,
DATABASE_URL, REDIS_URL, NODE_ENV, PORT. Expects .service and .port in context.
*/}}
{{- define "streamtool.commonEnv" -}}
- name: NODE_ENV
  value: production
- name: PORT
  value: {{ .port | quote }}
- name: SECRETS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "streamtool.secretName" . }}
      key: SECRETS_KEY
- name: SERVICE_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ include "streamtool.secretName" . }}
      key: SERVICE_TOKEN
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "streamtool.secretName" . }}
      key: DATABASE_URL
- name: REDIS_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "streamtool.secretName" . }}
      key: REDIS_URL
{{- end -}}

{{/*
Postgres connection string — internal StatefulSet Service or the
user-supplied external URL.
*/}}
{{- define "streamtool.databaseUrl" -}}
{{- if .Values.postgres.internal.enabled -}}
{{- printf "postgres://%s:%s@%s-postgres:5432/%s" .Values.postgres.auth.username .Values.auth.postgresPassword .Release.Name .Values.postgres.auth.database -}}
{{- else -}}
{{- .Values.postgres.externalDatabaseUrl -}}
{{- end -}}
{{- end -}}

{{/*
Redis connection string — internal StatefulSet Service or the user-supplied
external URL.
*/}}
{{- define "streamtool.redisUrl" -}}
{{- if .Values.redis.internal.enabled -}}
{{- printf "redis://%s-redis:6379" .Release.Name -}}
{{- else -}}
{{- .Values.redis.externalUrl -}}
{{- end -}}
{{- end -}}

{{/*
Standard ClusterIP Service for a service's HTTP port. Expects .service and .port.
*/}}
{{- define "streamtool.service" -}}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "streamtool.fullname" . }}
  namespace: {{ .Values.namespace }}
  labels:
    {{- include "streamtool.labels" . | nindent 4 }}
spec:
  selector:
    {{- include "streamtool.selectorLabels" . | nindent 4 }}
  ports:
    - name: http
      port: {{ .port }}
      targetPort: {{ .port }}
{{- end -}}

{{/*
Fails the chart render if a service that cannot safely run more than one
replica is configured for more than one. Every guarded service either
subscribes to the shared Redis pub/sub command fan-out (PUBLISH/PSUBSCRIBE,
no load-balancing) and/or owns a single-instance responsibility (a
process-local queue, an in-memory session, a DB accumulator, single-tenant
business logic). Running a second replica means every command/message is
processed twice, not load-balanced. See docs/ENGINEERING-REVIEW-2026-08-07.md
H1 and the comment above the matching hpa.<service> in values.yaml.
Expects .service and .replicas in context, e.g.:
  {{- include "streamtool.guardSingleReplica" (dict "service" "tts" "replicas" .Values.services.tts.replicaCount) }}
*/}}
{{- define "streamtool.guardSingleReplica" -}}
{{- if gt (.replicas | int) 1 -}}
{{- fail (printf "services.%s.replicaCount (and hpa.%s.maxReplicas, if set) must stay 1 — %s subscribes to the shared Redis pub/sub fan-out with no load-balancing (or otherwise owns a single-instance responsibility), so every replica processes every command/message. Scaling past one replica duplicates work rather than distributing it. See docs/ENGINEERING-REVIEW-2026-08-07.md H1." .service .service .service) -}}
{{- end -}}
{{- end -}}

{{/*
Standard liveness/readiness probes. Expects .port. Liveness always targets .healthPath (default
/health — pure "is the process up" check, no dependency calls). Readiness targets .readyPath if
set, otherwise falls back to .healthPath — pass "/ready" once a service has a real
dependency-aware readiness endpoint (see O3 / packages/shared/src/readiness.ts) so k8s stops
routing traffic to a replica that's up but can't reach Postgres/Redis.
The startup probe gives a pod 5 minutes before liveness counts: until core has migrated the database
every other service waits, for up to 240 s (waitForSchema in packages/db), and does not listen yet.
*/}}
{{- define "streamtool.probes" -}}
{{- $healthPath := .healthPath | default "/health" -}}
{{- $readyPath := .readyPath | default $healthPath -}}
startupProbe:
  httpGet:
    path: {{ $healthPath }}
    port: {{ .port }}
  periodSeconds: 10
  timeoutSeconds: 5
  failureThreshold: 30
readinessProbe:
  httpGet:
    path: {{ $readyPath }}
    port: {{ .port }}
  initialDelaySeconds: 5
  periodSeconds: 10
  timeoutSeconds: 5
livenessProbe:
  httpGet:
    path: {{ $healthPath }}
    port: {{ .port }}
  initialDelaySeconds: 10
  periodSeconds: 15
  timeoutSeconds: 5
  failureThreshold: 5
{{- end -}}
