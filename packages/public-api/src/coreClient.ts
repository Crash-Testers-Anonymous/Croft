/**
 * The only way this service ever touches streamer data — everything is
 * proxied through core's internal REST API over HTTP(S), authenticated with
 * the repo-wide SERVICE_TOKEN. Never import @streamtool/db here: this
 * service is designed to run with no network path to Postgres/Redis at all.
 */
import type { Theme } from '@streamtool/shared/theme';
import { config } from './config.js';

// core is reachable over the cluster network, not the public internet — tighter than the 10s
// convention used elsewhere in this repo for outbound calls to third-party APIs (see
// packages/core/src/plugins/builtin.ts's HTTP_REQUEST_TIMEOUT_MS, packages/integrations's
// FETCH_TIMEOUT_MS). Without this, a slow/hung core would hang every viewer-facing request this
// service proxies, indefinitely — this service absorbs public internet traffic, so that's an
// unbounded number of hung connections, not just one.
const REQUEST_TIMEOUT_MS = 8_000;

export class CoreApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(`core responded ${status}`);
  }
}

async function requestOnce<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.coreServiceToken) headers.authorization = `Bearer ${config.coreServiceToken}`;

  const res = await fetch(`${config.coreUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : undefined;
  if (!res.ok) throw new CoreApiError(res.status, data);
  return data as T;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    return await requestOnce<T>(method, path, body);
  } catch (err) {
    // A single retry is only safe for idempotent reads: a CoreApiError means core actually
    // answered (even with an error status), and any non-GET is a mutation — retrying a mutation
    // that already applied server-side but timed out on the response back could double-apply it
    // (e.g. double-redeem a store item, double-submit a song request). See O1 in the review.
    if (method !== 'GET' || err instanceof CoreApiError) throw err;
    return await requestOnce<T>(method, path, body);
  }
}

// --- Short-TTL cache for public GET reads (leaderboard/store/songqueue) ---
//
// public-api absorbs public internet traffic without hammering core, which for a lot of
// self-hosted installs sits behind the streamer's home connection. A short TTL is enough to
// flatten a burst of concurrent viewers hitting refresh without making data feel stale.

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();

async function cachedGet<T>(path: string, ttlMs = config.cacheTtlMs): Promise<T> {
  const hit = cache.get(path);
  if (hit && hit.expiresAt > Date.now()) return hit.value as T;
  const value = await request<T>('GET', path);
  cache.set(path, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

type StoreItem = Record<string, unknown>;

/** A store item without the number of the action behind it; core runs that itself on redeeming. */
const publicItem = ({ linkedActionId: _internal, ...item }: StoreItem) => item;

export const coreApi = {
  // Used by GET /ready (see http.ts) — core's own /health is a pure liveness check (no auth
  // required, see DEFAULT_PUBLIC_PATHS in @streamtool/shared), which is exactly what "is core
  // reachable" needs here; this service has no Postgres/Redis of its own to check.
  ping: () => requestOnce<unknown>('GET', '/health'),
  getLeaderboard: (limit: number) => cachedGet(`/loyalty/leaderboard?limit=${limit}`),
  getBalance: (platform: string, userId: string) =>
    request<{ balance: number }>('GET', `/loyalty/${platform}/${encodeURIComponent(userId)}`),
  getHistory: (platform: string, userId: string, limit: number) =>
    request('GET', `/loyalty/${platform}/${encodeURIComponent(userId)}/history?limit=${limit}`),
  getStore: async () => (await cachedGet<StoreItem[]>('/store')).map(publicItem),
  getCommands: () => cachedGet('/commands/public'),
  redeem: async (itemId: number, platform: string, userId: string, username: string) => {
    const result = await requestOrBusinessError<{ ok: boolean; error?: string; item?: StoreItem }>(
      'POST',
      `/store/${itemId}/redeem`,
      { platform, userId, username },
    );
    return result.item ? { ...result, item: publicItem(result.item) } : result;
  },
  getSongQueue: () => cachedGet('/songqueue'),
  getTheme: () => cachedGet<Theme>('/theme'),
  submitSongRequest: (platform: string, userId: string, username: string, query: string) =>
    requestOrBusinessError('POST', '/songqueue', { platform, userId, username, query }),
  // --- Game effects ---
  getEffects: () => cachedGet('/game-effects/menu', Math.min(config.cacheTtlMs, 5_000)),
  askEffect: (body: Record<string, unknown>) =>
    requestOrBusinessError('POST', '/game-effects/ask', body),
  readInvite: (token: string, state: string) =>
    request<{ host: string; login: string; regular: boolean; authorizeUrl: string }>(
      'POST',
      '/game-effects/invite/read',
      { token, state },
    ),
  acceptInvite: (token: string, code: string) =>
    request<{ manageToken: string }>('POST', '/game-effects/invite/accept', { token, code }),
  readGuestPage: (token: string) =>
    request<{ name: string; regular: boolean }>('POST', '/game-effects/guest-page/read', { token }),
  stopGuest: (token: string) => request('POST', '/game-effects/guest-page/stop', { token }),
};

/**
 * core answers "insufficient points" / "on cooldown" / "item disabled" with a 400 and a
 * `{ok:false,error}` body — an expected business outcome, not a proxy failure. Surface that body
 * to the caller instead of throwing, so the route handler can just forward it. Any other status
 * still throws.
 */
async function requestOrBusinessError<T extends { ok: boolean; error?: string }>(
  method: string,
  path: string,
  body: unknown,
): Promise<T> {
  try {
    return await request<T>(method, path, body);
  } catch (err) {
    if (err instanceof CoreApiError && (err.status === 400 || err.status === 429) && err.body) {
      return err.body as T;
    }
    throw err;
  }
}
