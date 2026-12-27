/**
 * Thin client for the twitch service's internal REST API — currently only used to fetch Twitch's
 * own clips for the clips-overlay (D5), merged with locally-uploaded files from clips.ts. Same
 * bearer-token-over-the-cluster-network convention as packages/dashboard/lib/core.ts/overlays.ts
 * (this repo's existing service-to-service call pattern) — SERVICE_TOKEN is the one shared secret
 * every service's HTTP API already requires (see @streamtool/shared's http-auth.ts), so this
 * reuses it rather than inventing a second token just for this one cross-service call.
 *
 * Deliberately NOT retried and NOT fatal on failure — twitch might be down, or the streamer might
 * not have connected a Twitch account yet, or (very plausibly, if this streamer is YouTube/TikTok-
 * only) there may be no Twitch clips to fetch at all. The clips-overlay's snapshot builder treats
 * an error here as "zero Twitch clips available," not a hard failure — the locally-uploaded pool
 * still works regardless.
 */
import { createLogger } from '@streamtool/shared';

const log = createLogger('overlays').child({ module: 'twitch-client' });

const TWITCH_URL = process.env.TWITCH_URL ?? 'http://twitch:4001';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;
const REQUEST_TIMEOUT_MS = 8_000;

export interface TwitchTopClip {
  id: string;
  url: string;
  embedUrl: string;
  title: string;
  creatorDisplayName: string;
  views: number;
  createdAt: string;
  thumbnailUrl: string;
  durationSeconds: number;
}

export async function fetchTwitchTopClips(limit: number): Promise<TwitchTopClip[]> {
  try {
    const res = await fetch(`${TWITCH_URL}/clips?limit=${encodeURIComponent(String(limit))}`, {
      headers: SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {},
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      log.warn('twitch clips fetch returned non-OK status', { status: res.status });
      return [];
    }
    return (await res.json()) as TwitchTopClip[];
  } catch (err) {
    log.warn('twitch clips fetch failed — continuing with local uploads only', { error: err });
    return [];
  }
}

export interface ShoutoutInfo {
  displayName: string;
  avatarUrl: string;
  game: string;
  clip: { embedUrl: string; title: string; seconds: number } | null;
}

/** null when Twitch is not connected or the channel does not exist: the card shows the name. */
export async function fetchShoutoutInfo(login: string): Promise<ShoutoutInfo | null> {
  if (!/^[A-Za-z0-9_]{1,25}$/.test(login)) return null;
  try {
    const res = await fetch(`${TWITCH_URL}/shoutout/${login}`, {
      headers: SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {},
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      log.warn('shoutout lookup returned non-OK status', { status: res.status });
      return null;
    }
    return (await res.json()) as ShoutoutInfo;
  } catch (err) {
    log.warn('shoutout lookup failed', { error: err });
    return null;
  }
}
