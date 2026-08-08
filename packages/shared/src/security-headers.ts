/**
 * Shared security-header middleware (H6 in the engineering review — live-verified that core,
 * overlays, and public-api set no Content-Security-Policy/X-Content-Type-Options/X-Frame-Options
 * and leak `X-Powered-By: Express`). Hand-rolled rather than pulling in `helmet`: the actual
 * header set every service here needs is small and stable, and a shared middleware applied by
 * every service's own createHttpApp is what prevents the next new service from re-introducing
 * the same omission — that property doesn't depend on which library sets the headers.
 *
 * Deliberately configurable per call site rather than one fixed policy for every service, because
 * "every service" here spans two very different threat shapes: core/twitch/integrations/tts/ai
 * are bearer-token-authenticated JSON APIs that never render HTML (a strict `default-src 'none'`
 * CSP is free and correct there), while overlays exists specifically to serve streamer-authored
 * HTML/JS as its whole purpose — a wrong, overly-strict CSP there wouldn't "harden" anything, it
 * would silently break legitimate overlays (inline scripts, third-party emote embeds) with no
 * clear error for the streamer to debug. public-api sets its own deliberate frame-ancestors CSP
 * for Twitch Extension embedding (see its own http.ts) and must not have that overwritten.
 */
// Framework-agnostic on purpose, same convention as http-auth.ts's MinimalRequest/MinimalResponse
// — so `shared` doesn't have to depend on express just for types. Every service's real express
// Request/Response is structurally compatible. Named distinctly from http-auth.ts's
// MinimalResponse/MinimalNext (a JSON-error-response shape, not a raw-header shape) rather than
// reusing those — the two middlewares need different minimal surfaces from Response.
export interface MinimalHeaderResponse {
  removeHeader(name: string): void;
  setHeader(name: string, value: string): void;
}

export type MinimalHeaderNext = () => void;

export interface SecurityHeadersOptions {
  /** Full `Content-Security-Policy` header value. Omit to not set one at all — for a service
   * that manages its own (public-api) or one where no safe default exists yet (overlays; see
   * this module's own doc comment). */
  contentSecurityPolicy?: string;
  /** `X-Frame-Options` value. Defaults to `'DENY'`. Pass `false` to omit entirely — for a service
   * that expresses its own framing policy via CSP `frame-ancestors` instead (modern browsers
   * prefer CSP's frame-ancestors over X-Frame-Options when both are present, but a service with
   * its own deliberate frame-ancestors, like public-api, should not also get a blanket DENY that
   * could shadow it in older browsers that only understand X-Frame-Options). */
  frameOptions?: string | false;
}

/** `default-src 'none'` — the correct CSP for a JSON-only API that never renders HTML: refuses
 * every resource type unless a more specific directive allows it, and none do here. Shared
 * constant so every JSON-API service call site states the same intent rather than each writing
 * the same literal string. */
export const JSON_API_CSP = "default-src 'none'";

export function securityHeaders(options: SecurityHeadersOptions = {}) {
  const { contentSecurityPolicy, frameOptions = 'DENY' } = options;
  return (_req: unknown, res: MinimalHeaderResponse, next: MinimalHeaderNext): void => {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (frameOptions) res.setHeader('X-Frame-Options', frameOptions);
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (contentSecurityPolicy) res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    next();
  };
}
