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
  /https:\/\/hooks\.slack(?:-gov)?\.com\/[^\s"'`]+/gi,
  // Well-known token shapes, wherever they are typed.
  /\b(?:sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|xox[abposr]-[a-z0-9-]{10,})/gi,
  /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]+/gi,
  /([?&](?:key|token|access_token|api_key|apikey|secret|password|auth)=)[^&\s]+/gi,
];

export const REDACTED = '[redacted]';
export const CODE_NOT_STORED = '[code not stored]';
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
// `password = "x"`, `"token":"x"`, `Authorization: 'x'` inside a longer text.
const ASSIGNED =
  /((?:password|passwd|secret|token|api[-_]?key|stream[-_]?key|private[-_]?key|authorization|cookie|credential)[\w-]*\\?["'`]?\s*[:=]\s*\\?)(["'`])(?:(?!\2)[^\\\n])+/gi;
const MAX_STRING = 1000;
const MAX_ENTRIES = 100;
const MAX_DEPTH = 8;

/** A string that is itself JSON is redacted by field name, like any other object. */
function redactJson(value: string, depth: number): string | null {
  if (!/^\s*[[{]/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    const clean = redact(parsed, depth + 1);
    return JSON.stringify(clean) === JSON.stringify(parsed) ? null : JSON.stringify(clean);
  } catch {
    return null;
  }
}

function redactString(value: string, depth: number): string {
  let out = redactJson(value, depth) ?? value;
  for (const pattern of SECRET_VALUES) {
    out = out.replace(pattern, (_match, prefix) =>
      typeof prefix === 'string' ? `${prefix}${REDACTED}` : REDACTED,
    );
  }
  out = out.replace(ASSIGNED, `$1$2${REDACTED}`).replace(EMAIL, REDACTED);
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…` : out;
}

/** A bounded, secret-free copy of any JSON-like value. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactString(value, depth);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '…';
  if (Array.isArray(value)) return value.slice(0, MAX_ENTRIES).map((v) => redact(v, depth + 1));
  const object = value as Record<string, unknown>;
  // A step (also one nested in a random branch): custom code is never stored.
  if (object.stepType === 'code.execute') {
    return { stepType: object.stepType, params: { code: CODE_NOT_STORED } };
  }
  // { name: 'Authorization', value: '...' } pairs, as header and variable lists are written.
  const secretPair = [object.name, object.key, object.header].some(
    (n) => typeof n === 'string' && SECRET_KEY.test(n),
  );
  return Object.fromEntries(
    Object.entries(object)
      .slice(0, MAX_ENTRIES)
      .map(([k, v]) => [
        k,
        (SECRET_KEY.test(k) || (secretPair && k === 'value')) && v !== null && v !== ''
          ? REDACTED
          : redact(v, depth + 1),
      ]),
  );
}

/** A step's configured values as history keeps them. */
export function redactStepParams(stepType: string, params: unknown): unknown {
  return (redact({ stepType, params }) as { params: unknown }).params;
}
