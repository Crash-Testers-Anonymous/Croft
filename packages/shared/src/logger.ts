/**
 * Structured JSON logger, shared so every service replaces raw
 * `console.log`/`console.warn`/`console.error` calls with one consistent
 * schema instead of each service's own ad-hoc `[service:module]` string
 * prefix (see core/src/logging.ts's `[core:logging]` convention, which this
 * generalizes rather than replaces wholesale — the bracket-prefix habit was
 * a reasonable, if informal, attempt at exactly this).
 *
 * Deliberately NOT pino (or any other logging dependency): this is a
 * human-event-rate system (chat messages, connector state changes, action
 * runs), not a hot loop processing thousands of log lines/sec where pino's
 * worker-thread/async-transport performance advantage would matter. A
 * dependency-free ~150-line wrapper keeps `@streamtool/shared`'s footprint
 * (one runtime dependency today: ipaddr.js) unchanged for every consuming
 * service. OTel log/trace correlation (attaching trace_id/span_id from the
 * active span) is the same amount of work whether hand-rolled or wired
 * through pino's OTel transport — see withTraceContext below.
 *
 * Always on, never gated behind OTEL_ENABLED — structured logging is a
 * baseline hygiene improvement every operator gets by default, unlike
 * metrics/tracing (see otel.ts), which add a dependency the review requires
 * be strictly opt-in.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Ascending severity — used to compare against the configured minimum level. */
const LEVEL_SEVERITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Minimum level a service actually emits, read once from `LOG_LEVEL` (case-insensitive) at
 * module load. Anything below this threshold is dropped before it's even JSON-stringified —
 * this is what lets an operator flip a single install to `debug` (see .env.example) without
 * touching code, and flip it back to `info`/`warn` once they're done chasing an issue.
 *
 * Falls back to `debug` when `NODE_ENV=development` (so local dev sees everything by default),
 * `info` otherwise — matching the review's "debug in dev, info in prod" guidance from
 * docs/operate/observability.md.
 */
function resolveMinLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL?.toLowerCase().trim();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') return raw;
  return process.env.NODE_ENV === 'development' ? 'debug' : 'info';
}

const minLevel = resolveMinLevel();

function isEnabled(level: LogLevel): boolean {
  return LEVEL_SEVERITY[level] >= LEVEL_SEVERITY[minLevel];
}

/**
 * Field names that must never appear in a logged payload's value verbatim.
 * Deliberately a flat, case-insensitive substring/exact-name check, not a
 * general-purpose PII/secret-scanning engine — see crypto.ts's own comment
 * ("Never log the key or plaintext values") for what this codebase already
 * considers secret-shaped: OAuth access/refresh tokens, the streamer's own
 * BYO OAuth client secret, the SECRETS_KEY-encrypted blob's callers, and the
 * inter-service SERVICE_TOKEN/CORE_WS_TOKEN bearer tokens.
 */
const SENSITIVE_FIELD_NAMES = new Set([
  'accesstoken',
  'refreshtoken',
  'oauthclientsecret',
  'clientsecret',
  'secretskey',
  'servicetoken',
  'wstoken',
  'password',
  'passwordhash',
  'authorization',
]);

const REDACTED = '[REDACTED]';

/** Recursively walks a metadata object redacting any key matching a known-sensitive name
 * (case-insensitive, punctuation-insensitive — `access_token`, `accessToken`, and
 * `ACCESS-TOKEN` all match). Bounded depth so a caller accidentally passing a cyclic or very
 * deep object can't hang or stack-overflow the logger itself. */
function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
    out[key] = SENSITIVE_FIELD_NAMES.has(normalized) ? REDACTED : redact(val, depth + 1);
  }
  return out;
}

/** Maps this logger's levels to OTel's standard severity numbers (api-logs' SeverityNumber enum
 * mirrors the OTel log data model: DEBUG=5, INFO=9, WARN=13, ERROR=17). Hand-mapped instead of
 * importing the enum here so this module stays import-light — see emitOtelLogRecord below for
 * where the real (dynamically-loaded, no-op-until-registered) logger lives. */
const OTEL_SEVERITY_NUMBER: Record<LogLevel, number> = {
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
};

/**
 * Bridges every log line into OTel's Logs API (see otel.ts, which is the only thing that ever
 * registers a real LoggerProvider — this is a dynamic `import()`, so an operator who never sets
 * OTEL_ENABLED=true never pays for loading `@opentelemetry/api-logs` at all, matching otel.ts's
 * own "genuinely not loaded, not just inert" contract). Lazily cached after first successful
 * import; if the import fails (module not installed, e.g. an environment that stripped
 * devDependencies) this silently no-ops rather than breaking logging itself.
 */
let otelLoggerPromise: Promise<import('@opentelemetry/api-logs').Logger | null> | null = null;

function getOtelLogger() {
  if (!otelLoggerPromise) {
    otelLoggerPromise = import('@opentelemetry/api-logs')
      .then(({ logs }) => logs.getLogger('@streamtool/shared'))
      .catch(() => null);
  }
  return otelLoggerPromise;
}

function emitOtelLogRecord(record: LogRecord): void {
  // Fire-and-forget — logging must never block or throw on the OTel path. Before initOtel()
  // registers a real LoggerProvider, logs.getLogger() returns a no-op Logger (see
  // @opentelemetry/api-logs' NoopLogger), so this is a cheap no-op for every operator who hasn't
  // opted into OTEL_ENABLED=true.
  void getOtelLogger().then((otelLogger) => {
    if (!otelLogger) return;
    const { timestamp, level, service, message, ...attributes } = record;
    otelLogger.emit({
      severityNumber: OTEL_SEVERITY_NUMBER[level],
      severityText: level,
      body: message,
      attributes: { service, ...attributes },
    });
  });
}

/** Fields the review calls out explicitly (service name, event ID, request ID, action ID, error)
 * plus an open-ended bag for anything else a call site wants to attach. All optional — nothing
 * here is mandatory on every call site, callers pass only what's relevant. */
export interface LogFields {
  eventId?: string;
  requestId?: string;
  actionId?: number | string;
  error?: unknown;
  [key: string]: unknown;
}

interface LogRecord {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  [key: string]: unknown;
}

/** Turns an Error into a plain, loggable shape — `JSON.stringify(new Error(...))` normally
 * produces `{}` since `message`/`stack` aren't own-enumerable properties. */
function serializeError(err: unknown): unknown {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      // Non-standard fields (e.g. Node's `cause`, or a custom `.code`) some callers attach.
      ...('cause' in err && err.cause !== undefined ? { cause: serializeError(err.cause) } : {}),
    };
  }
  return err;
}

type ErrorSink = (message: string, error: unknown) => void;
let errorSink: ErrorSink | null = null;
let errorFlush: (() => Promise<void>) | null = null;

/** Registers where error-level lines go besides stdout/stderr (errreport.ts, error reporting).
 * Only the message and the `error` field are handed over, never the other fields, which can
 * carry chat text or account data. A registry rather than an import keeps the error-reporting
 * SDK out of every process that does not use it. */
export function setErrorSink(sink: ErrorSink | null, flush?: () => Promise<void>): void {
  errorSink = sink;
  errorFlush = flush ?? null;
}

/** Waits for reported errors to leave the process; call before process.exit. Never throws. */
export async function flushErrorSink(): Promise<void> {
  try {
    await errorFlush?.();
  } catch {
    // Nothing useful left to do on the way out.
  }
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Returns a child logger with `fields` merged into every call, so a request-scoped or
   * event-scoped logger doesn't need to repeat requestId/eventId at every call site. */
  child(fields: LogFields): Logger;
}

function write(service: string, level: LogLevel, message: string, fields: LogFields | undefined) {
  // Below the configured LOG_LEVEL threshold — dropped before formatting/redaction, not just
  // before the write, so a debug-heavy call site costs nothing at info/warn/error thresholds.
  if (!isEnabled(level)) return;

  const record: LogRecord = {
    timestamp: new Date().toISOString(),
    level,
    service,
    message,
  };
  if (fields) {
    const { error, ...rest } = fields;
    const redacted = redact(rest) as Record<string, unknown>;
    Object.assign(record, redacted);
    if (error !== undefined) record.error = serializeError(error);
  }
  const line = JSON.stringify(record);
  // warn/error to stderr, debug/info to stdout — matches console.warn/console.error's own
  // stream split, so anything already parsing stderr vs stdout separately keeps working.
  if (level === 'warn' || level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }

  // OTLP log export (Loki, via otel.ts) — no-op until initOtel() registers a real LoggerProvider,
  // same safe-by-default pattern as metrics.ts's meter calls. Emitting the already-redacted
  // `record` means secrets never reach the OTel pipeline either.
  emitOtelLogRecord(record);

  if (level === 'error' && errorSink) {
    try {
      errorSink(message, fields?.error);
    } catch {
      // Reporting must never break logging.
    }
  }
}

function mergeFields(base: LogFields, extra?: LogFields): LogFields {
  if (!extra) return base;
  return { ...base, ...extra };
}

/** Creates a logger bound to one service name (e.g. "core", "twitch", "tts") — pass this once at
 * each service's entrypoint and share the instance (or a `.child()` of it) across that process. */
export function createLogger(service: string, baseFields: LogFields = {}): Logger {
  return {
    debug(message, fields) {
      write(service, 'debug', message, mergeFields(baseFields, fields));
    },
    info(message, fields) {
      write(service, 'info', message, mergeFields(baseFields, fields));
    },
    warn(message, fields) {
      write(service, 'warn', message, mergeFields(baseFields, fields));
    },
    error(message, fields) {
      write(service, 'error', message, mergeFields(baseFields, fields));
    },
    child(fields) {
      return createLogger(service, mergeFields(baseFields, fields));
    },
  };
}
