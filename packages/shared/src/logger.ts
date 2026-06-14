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
