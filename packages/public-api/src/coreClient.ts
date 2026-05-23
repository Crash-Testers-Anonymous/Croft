/**
 * The only way this service ever touches streamer data — everything is
 * proxied through core's internal REST API over HTTP(S), authenticated with
 * the repo-wide SERVICE_TOKEN. Never import @streamtool/db here: this
 * service is designed to run with no network path to Postgres/Redis at all.
 */
import { config } from './config.js';

export class CoreApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(`core responded ${status}`);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.coreServiceToken) headers.authorization = `Bearer ${config.coreServiceToken}`;

  const res = await fetch(`${config.coreUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : undefined;
  if (!res.ok) throw new CoreApiError(res.status, data);
  return data as T;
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

async function cachedGet<T>(path: string): Promise<T> {
  const hit = cache.get(path);
  if (hit && hit.expiresAt > Date.now()) return hit.value as T;
  const value = await request<T>('GET', path);
  cache.set(path, { value, expiresAt: Date.now() + config.cacheTtlMs });
  return value;
}

export const coreApi = {
  getLeaderboard: (limit: number) => cachedGet(`/loyalty/leaderboard?limit=${limit}`),
  getBalance: (platform: string, userId: string) =>
    request<{ balance: number }>('GET', `/loyalty/${platform}/${encodeURIComponent(userId)}`),
  getHistory: (platform: string, userId: string, limit: number) =>
    request('GET', `/loyalty/${platform}/${encodeURIComponent(userId)}/history?limit=${limit}`),
  getStore: () => cachedGet('/store'),
  redeem: (itemId: number, platform: string, userId: string, username: string) =>
    requestOrBusinessError('POST', `/store/${itemId}/redeem`, { platform, userId, username }),
  getSongQueue: () => cachedGet('/songqueue'),
  submitSongRequest: (platform: string, userId: string, username: string, query: string) =>
    requestOrBusinessError('POST', '/songqueue', { platform, userId, username, query }),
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
