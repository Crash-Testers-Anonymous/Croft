/**
 * public-api is the one service in this project meant to run on a totally
 * different, internet-facing host from the rest of the stack (see README /
 * Vikunja Phase 14) — so unlike every other service it never reads
 * DATABASE_URL or REDIS_URL. Its only backend dependency is core's
 * authenticated internal REST API.
 */
import { resolveServiceToken } from '@streamtool/shared/http-auth';

function requireInProduction(value: string | undefined, name: string): string | undefined {
  if (!value && process.env.NODE_ENV === 'production') {
    throw new Error(`[public-api] ${name} is not set — refusing to start in production.`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4008),
  coreUrl: (process.env.CORE_URL ?? 'http://core:4000').replace(/\/$/, ''),
  // Bearer token public-api presents to core — same repo-wide SERVICE_TOKEN every service uses.
  coreServiceToken: requireInProduction(resolveServiceToken(), 'SERVICE_TOKEN'),

  // Signs the session cookie issued after a viewer completes Twitch OAuth. Deliberately separate
  // from SERVICE_TOKEN: this secret is only ever handled by public-api, which may run on a
  // completely different, lower-trust host than core/SECRETS_KEY.
  sessionSecret: requireInProduction(
    process.env.PUBLIC_API_SESSION_SECRET,
    'PUBLIC_API_SESSION_SECRET',
  ),
  sessionTtlSeconds: Number(process.env.PUBLIC_API_SESSION_TTL_SECONDS ?? 60 * 60 * 24 * 7),

  // Viewer-scoped Twitch app (identity-only, no channel permissions) — deliberately separate from
  // the streamer's broadcaster-scoped app registration used by packages/twitch.
  twitchViewerClientId: process.env.TWITCH_VIEWER_CLIENT_ID,
  twitchViewerClientSecret: process.env.TWITCH_VIEWER_CLIENT_SECRET,
  twitchViewerRedirectUri: process.env.TWITCH_VIEWER_REDIRECT_URI,

  // Base64 secret Twitch issues per-Extension for signing the JWT it hands the extension iframe.
  // Optional today (no Extension exists yet) — verifyExtensionJwt() is unreachable without it.
  twitchExtensionSecret: process.env.TWITCH_EXTENSION_SECRET,

  // Comma-separated list of origins allowed to make credentialed requests (the public frontend,
  // and *.ext-twitch.tv for the eventual Extension panel).
  publicOrigins: (process.env.PUBLIC_API_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  allowTwitchExtensionFraming: process.env.PUBLIC_API_ALLOW_EXTENSION_FRAMING !== 'false',

  cacheTtlMs: Number(process.env.PUBLIC_API_CACHE_TTL_MS ?? 20_000),
  rateLimitWindowMs: Number(process.env.PUBLIC_API_RATE_LIMIT_WINDOW_MS ?? 60_000),
  rateLimitMax: Number(process.env.PUBLIC_API_RATE_LIMIT_MAX ?? 60),
};
