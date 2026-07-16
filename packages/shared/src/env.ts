/**
 * Validate-and-fall-back-on-garbage-input env parsing — a blank/non-numeric env var falls back
 * to the caller's default instead of producing NaN and silently breaking whatever consumes it
 * (e.g. a bad CORE_EVENTS_BLOCK_MS turning into `BLOCK NaN` would be a confusing way to find
 * out). Previously duplicated identically across packages/core, overlays, ai, tts, and db's own
 * client.ts (five byte-for-byte copies) — consolidated here for the same reason redis-bus.ts's
 * wrappers were: a future change (e.g. supporting a unit suffix, or negative-as-"disabled")
 * becomes a one-file change instead of a five-file one.
 */
export function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
