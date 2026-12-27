/**
 * Removes secrets from what run history stores and shows. Matches by field name and by the shape
 * of the value, so a token pasted into a free-form field (an HTTP header, an OBS raw request) is
 * still caught.
 */
const SECRET_KEY =
  /(password|passwd|secret|token|api[-_]?key|stream[-_]?key|private[-_]?key|authorization|cookie|webhook[-_]?url|credential)|^key$/i;

const SECRET_VALUES: RegExp[] = [
  /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi,
  /\b(?:bearer|basic)\s+[a-z0-9._~+/=-]{8,}/gi,
  /\boauth:[a-z0-9]{10,}/gi,
  /\/\/[^/\s:@]+:[^/\s@]+@/g,
  /([?&](?:key|token|access_token|api_key|apikey|secret|password|auth)=)[^&\s]+/gi,
];

export const REDACTED = '[redacted]';
const MAX_STRING = 1000;
const MAX_ENTRIES = 100;
const MAX_DEPTH = 8;

function redactString(value: string): string {
  let out = value;
  for (const pattern of SECRET_VALUES) {
    out = out.replace(pattern, (_match, prefix) =>
      typeof prefix === 'string' ? `${prefix}${REDACTED}` : REDACTED,
    );
  }
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…` : out;
}

/** A bounded, secret-free copy of any JSON-like value. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '…';
  if (Array.isArray(value)) return value.slice(0, MAX_ENTRIES).map((v) => redact(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, MAX_ENTRIES)
      .map(([k, v]) => [
        k,
        SECRET_KEY.test(k) && v !== null && v !== '' ? REDACTED : redact(v, depth + 1),
      ]),
  );
}
