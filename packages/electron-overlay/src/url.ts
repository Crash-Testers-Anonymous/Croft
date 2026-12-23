/**
 * Resolves an overlay path against the configured overlays service and appends the overlay token.
 *
 * `new URL(path, base)` silently ignores `base` when `path` is itself absolute, so a stored path
 * of "https://elsewhere/" would escape the configured service; those resolve to null. The token
 * is required by the service's overlay WebSocket (and every write route) in production.
 */
export function resolveOverlayUrl(base: string, path: string, token?: string): string | null {
  try {
    const resolved = new URL(path, base);
    if (resolved.origin !== new URL(base).origin) return null;
    if (token && !resolved.searchParams.has('token')) resolved.searchParams.set('token', token);
    return resolved.toString();
  } catch {
    return null;
  }
}
