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
{{- printf "%s/streamtool-%s:%s" .Values.image.registry .service $tag -}}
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
- name: CHAT_LOGGING_ENABLED
  value: {{ .Values.chatLogging.enabled | quote }}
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
replica is configured for more than one. Every service in this chart except
dashboard subscribes to the shared Redis pub/sub fan-out (PUBLISH/PSUBSCRIBE,
no consumer groups) and/or owns some other de-dup responsibility (a
process-local queue, an in-memory session, a DB accumulator) — running a
second replica means every message/event is processed twice, not
load-balanced. See REVIEW-main.md R2/R3 and the comment above hpa.core in
values.yaml. Expects .service and .replicas in context, e.g.:
  {{- include "streamtool.guardSingleReplica" (dict "service" "tts" "replicas" .Values.services.tts.replicaCount) }}
*/}}
{{- define "streamtool.guardSingleReplica" -}}
{{- if gt (.replicas | int) 1 -}}
{{- fail (printf "services.%s.replicaCount (and hpa.%s.maxReplicas, if set) must stay 1 — %s subscribes to the shared Redis pub/sub fan-out with no consumer groups (or otherwise owns de-dup responsibility that assumes a single instance), so every replica processes every message/event. Scaling past one replica duplicates work rather than distributing it. See REVIEW-main.md R2/R3." .service .service .service) -}}
{{- end -}}
{{- end -}}

{{/*
Standard liveness/readiness probes. Expects .port. Liveness always targets .healthPath (default
/health — pure "is the process up" check, no dependency calls). Readiness targets .readyPath if
set, otherwise falls back to .healthPath — pass "/ready" once a service has a real
dependency-aware readiness endpoint (see O3 / packages/shared/src/readiness.ts) so k8s stops
routing traffic to a replica that's up but can't reach Postgres/Redis.
*/}}
{{- define "streamtool.probes" -}}
{{- $healthPath := .healthPath | default "/health" -}}
{{- $readyPath := .readyPath | default $healthPath -}}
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
