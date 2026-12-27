/**
 * The now-playing state: players push to it (POST, Tuna relayed by the overlay, ListenBrainz
 * clients) and it polls Spotify, Navidrome and a ListenBrainz server when those are set up. The
 * current track lives in Postgres; overlays are told when it changes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { type Database, nowPlayingConfig, nowPlayingState } from '@streamtool/db';
import {
  createLogger,
  type NowPlayingSource,
  parseListenBrainzPlayingNow,
  parseSpotify,
  parseSubsonicNowPlaying,
  type Track,
} from '@streamtool/shared';
import { decryptSecret, encryptSecret } from '@streamtool/shared/crypto';
import { eq } from 'drizzle-orm';

const log = createLogger('overlays');

export const POLL_MS = 5_000;
const POLLED_TTL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 4_000;

const spotifyApi = () => process.env.SPOTIFY_API_URL ?? 'https://api.spotify.com';
const spotifyAccounts = () => process.env.SPOTIFY_ACCOUNTS_URL ?? 'https://accounts.spotify.com';

export async function nowPlayingSettings(db: Database) {
  const [row] = await db.select().from(nowPlayingConfig).where(eq(nowPlayingConfig.id, 1));
  const s = (row?.settings ?? {}) as Record<string, unknown>;
  const plain = (key: string) => (typeof s[key] === 'string' ? (s[key] as string) : '');
  const secret = (value: string) => {
    if (!value) return '';
    try {
      return decryptSecret(value);
    } catch (error) {
      log.error('a now-playing secret cannot be decrypted', { error });
      return '';
    }
  };
  return {
    apiToken: secret(plain('apiToken')),
    spotify: {
      clientId: plain('spotifyClientId'),
      clientSecret: secret(plain('spotifyClientSecret')),
      refreshToken: secret(row?.spotifyRefreshToken ?? ''),
    },
    navidrome: {
      url: plain('navidromeUrl'),
      user: plain('navidromeUser'),
      password: secret(plain('navidromePassword')),
    },
    listenbrainz: { url: plain('listenbrainzUrl'), user: plain('listenbrainzUser') },
  };
}
export type NowPlayingSettings = Awaited<ReturnType<typeof nowPlayingSettings>>;

function subsonicUrl(
  navidrome: NowPlayingSettings['navidrome'],
  method: string,
  extra: Record<string, string> = {},
): string {
  const salt = randomBytes(8).toString('hex');
  const params = new URLSearchParams({
    u: navidrome.user,
    // The Subsonic API's token scheme: md5(password + salt).
    t: createHash('md5')
      .update(navidrome.password + salt)
      .digest('hex'),
    s: salt,
    v: '1.16.1',
    c: 'croft',
    f: 'json',
    ...extra,
  });
  return `${navidrome.url.replace(/\/+$/, '')}/rest/${method}?${params}`;
}

/** Plain fetch: these servers are normally on the LAN. */
const get = (url: string, headers?: Record<string, string>) =>
  fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

const trackKey = (t: Track | null) =>
  t ? JSON.stringify([t.title, t.artist, t.album, t.coverUrl, t.source]) : '';

/** Whether a player sent the track or Croft fetched it. */
type Via = 'push' | 'poll';

export function createNowPlaying(db: Database, push: (track: Track | null) => void) {
  const lastFrom = new Map<string, { key: string; until: number }>();
  let shown = '';
  let queue: Promise<unknown> = Promise.resolve();
  let spotifyToken: { value: string; expires: number; refreshToken: string } | null = null;
  let spotifyPausedUntil = 0;

  async function stored(): Promise<(Track & { via?: Via }) | null> {
    const [row] = await db.select().from(nowPlayingState).where(eq(nowPlayingState.id, 1));
    if (!row || row.expiresAt.getTime() <= Date.now()) return null;
    return row.track as unknown as Track & { via?: Via };
  }

  async function current(): Promise<Track | null> {
    const found = await stored();
    if (!found) return null;
    const { via: _, ...t } = found;
    return t;
  }

  async function sync(): Promise<void> {
    const t = await current();
    if (trackKey(t) === shown) return;
    shown = trackKey(t);
    push(t);
  }

  /** A source takes over the screen only when what it plays changes, so two players that are
   * both running do not flip between each other. "Stopped" only clears its own track: a poll that
   * finds nothing never removes what a player pushed. */
  async function apply(
    source: NowPlayingSource,
    t: Track | null,
    ttlMs: number,
    via: Via,
  ): Promise<void> {
    const showing = await stored();
    const own = showing?.source === source && (showing.via ?? 'push') === via;
    // A source that went quiet and comes back counts as new, even with the same song.
    const last = lastFrom.get(`${via}:${source}`);
    const changed = !last || last.until <= Date.now() || last.key !== trackKey(t);
    lastFrom.set(`${via}:${source}`, { key: trackKey(t), until: Date.now() + ttlMs });
    if (!t) {
      if (own) {
        await db.delete(nowPlayingState).where(eq(nowPlayingState.id, 1));
      }
    } else if (!showing || own || changed) {
      const values = {
        track: { ...t, via } as unknown as Record<string, unknown>,
        expiresAt: new Date(Date.now() + ttlMs),
      };
      await db
        .insert(nowPlayingState)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: nowPlayingState.id, set: values });
    }
    await sync();
  }

  function report(
    source: NowPlayingSource,
    t: Track | null,
    ttlMs: number,
    via: Via = 'push',
  ): Promise<void> {
    const next = queue.then(() => apply(source, t, ttlMs, via));
    queue = next.catch(() => undefined);
    return next;
  }

  async function spotifyAccessToken(spotify: NowPlayingSettings['spotify']): Promise<string> {
    if (
      spotifyToken &&
      spotifyToken.refreshToken === spotify.refreshToken &&
      spotifyToken.expires > Date.now()
    ) {
      return spotifyToken.value;
    }
    const res = await fetch(`${spotifyAccounts()}/api/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${spotify.clientId}:${spotify.clientSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: spotify.refreshToken,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      spotifyPausedUntil = Date.now() + 60_000;
      throw new Error(`Spotify token refresh answered ${res.status}`);
    }
    const body = (await res.json()) as {
      access_token: string;
      expires_in: number;
      refresh_token?: string;
    };
    if (body.refresh_token && body.refresh_token !== spotify.refreshToken) {
      await db
        .update(nowPlayingConfig)
        .set({ spotifyRefreshToken: encryptSecret(body.refresh_token) })
        .where(eq(nowPlayingConfig.id, 1));
    }
    spotifyToken = {
      value: body.access_token,
      expires: Date.now() + (body.expires_in - 60) * 1000,
      refreshToken: body.refresh_token ?? spotify.refreshToken,
    };
    return body.access_token;
  }

  async function pollSpotify(spotify: NowPlayingSettings['spotify']): Promise<Track | null> {
    const token = await spotifyAccessToken(spotify);
    const res = await get(
      `${spotifyApi()}/v1/me/player/currently-playing?additional_types=episode`,
      { authorization: `Bearer ${token}` },
    );
    if (res.status === 204) return null;
    if (res.status === 429) {
      spotifyPausedUntil = Date.now() + (Number(res.headers.get('retry-after')) || 30) * 1000;
    }
    if (res.status === 401) spotifyToken = null;
    if (!res.ok) throw new Error(`Spotify answered ${res.status}`);
    return parseSpotify(await res.json());
  }

  async function poll(): Promise<void> {
    const { spotify, navidrome, listenbrainz } = await nowPlayingSettings(db);
    const sources: [NowPlayingSource, () => Promise<Track | null>][] = [];
    if (
      spotify.clientId &&
      spotify.clientSecret &&
      spotify.refreshToken &&
      Date.now() >= spotifyPausedUntil
    ) {
      sources.push(['spotify', () => pollSpotify(spotify)]);
    }
    if (navidrome.url && navidrome.user && navidrome.password) {
      sources.push([
        'navidrome',
        async () => {
          const res = await get(subsonicUrl(navidrome, 'getNowPlaying'));
          if (!res.ok) throw new Error(`Navidrome answered ${res.status}`);
          return parseSubsonicNowPlaying(
            await res.json(),
            navidrome.user,
            (id) => `/now-playing/cover?id=${encodeURIComponent(id)}`,
          );
        },
      ]);
    }
    if (listenbrainz.url && listenbrainz.user) {
      sources.push([
        'listenbrainz',
        async () => {
          const res = await get(
            `${listenbrainz.url.replace(/\/+$/, '')}/1/user/${encodeURIComponent(listenbrainz.user)}/playing-now`,
          );
          if (!res.ok) throw new Error(`ListenBrainz answered ${res.status}`);
          return parseListenBrainzPlayingNow(await res.json());
        },
      ]);
    }
    await Promise.all(
      sources.map(async ([source, read]) => {
        try {
          await report(source, await read(), POLLED_TTL_MS, 'poll');
        } catch (error) {
          log.warn(`now-playing: ${source} could not be read`, { error });
        }
      }),
    );
  }

  return {
    current,
    report,
    poll,
    /** Polls and expires every few seconds; one round at a time. */
    start(): () => void {
      let timer: NodeJS.Timeout | undefined;
      let stopped = false;
      const tick = async () => {
        try {
          await poll();
          await sync();
        } catch (error) {
          log.warn('now-playing tick failed', { error });
        }
        if (!stopped) timer = setTimeout(tick, POLL_MS);
      };
      timer = setTimeout(tick, POLL_MS);
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
    /** Navidrome cover art, for the current track only: the overlay never sees the password. */
    async cover(id: string): Promise<Response | null> {
      const t = await current();
      if (t?.coverUrl !== `/now-playing/cover?id=${encodeURIComponent(id)}`) return null;
      const { navidrome } = await nowPlayingSettings(db);
      if (!navidrome.url) return null;
      const res = await get(subsonicUrl(navidrome, 'getCoverArt', { id, size: '400' }));
      return res.ok && res.headers.get('content-type')?.startsWith('image/') ? res : null;
    },
  };
}
export type NowPlaying = ReturnType<typeof createNowPlaying>;
