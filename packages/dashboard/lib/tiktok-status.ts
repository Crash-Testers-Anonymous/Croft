/**
 * TikTok has no OAuth — there's no "connected account" concept the Platforms page can render for
 * it the way it does for Twitch/YouTube (a saved username just means "configured," not "the
 * bot is actually watching a live room right now"). This reads the tiktok service's own
 * `/health` (see packages/tiktok/src/index.ts, `connected: connector.isLiveConnected()`) to show
 * a real LIVE/offline signal instead of conflating "username saved" with "connected."
 */
const TIKTOK_URL = process.env.TIKTOK_URL ?? 'http://tiktok:4003';
const REQUEST_TIMEOUT_MS = 3_000;

export interface TikTokLiveStatus {
  /** True once the WebCast connection to the configured room is actually open. */
  live: boolean;
}

/** Never throws — an unreachable tiktok service just means "unknown," not a broken page. */
export async function fetchTikTokLiveStatus(): Promise<TikTokLiveStatus | null> {
  try {
    const res = await fetch(`${TIKTOK_URL}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return { live: Boolean(body.connected) };
  } catch {
    return null;
  }
}
