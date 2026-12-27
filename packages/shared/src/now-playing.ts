/**
 * Now playing: what a track is, and how each source describes one. Parsers return the track, null
 * for "nothing is playing", or undefined for a body they do not understand.
 */

export type NowPlayingSource = 'api' | 'tuna' | 'listenbrainz' | 'navidrome' | 'spotify';

export interface Track {
  title: string;
  artist: string;
  album: string;
  /** http(s) URL, or a path on the overlays service; '' for none. */
  coverUrl: string;
  source: NowPlayingSource;
  durationMs?: number;
  positionMs?: number;
}

type Json = Record<string, unknown>;

const object = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const positive = (v: unknown) => (Number(v) > 0 ? Number(v) : undefined);

const text = (v: unknown) =>
  typeof v === 'string'
    ? v
        // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what is being removed
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .trim()
        .slice(0, 200)
    : '';

function webUrl(v: unknown): string {
  if (typeof v !== 'string' || v.length > 1000) return '';
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

function track(fields: Partial<Track> & { source: NowPlayingSource }): Track | null {
  const title = text(fields.title);
  if (!title) return null;
  return {
    ...fields,
    title,
    artist: text(fields.artist),
    album: text(fields.album),
    coverUrl: fields.coverUrl ?? '',
  };
}

/** The POST endpoint: `{title, artist, ...}`, or Tuna's `{data: {title, artists, status, ...}}`. */
export function parsePostedTrack(body: unknown): Track | null | undefined {
  const outer = object(body);
  const tuna = outer.data !== undefined;
  const b = tuna ? object(outer.data) : outer;
  if (b.playing === false || (typeof b.status === 'string' && b.status !== 'playing')) return null;
  if (typeof b.title !== 'string') return undefined;
  return track({
    source: tuna ? 'tuna' : 'api',
    title: b.title,
    artist: list(b.artists).map(text).filter(Boolean).join(', ') || text(b.artist),
    album: text(b.album),
    coverUrl: webUrl(b.cover_url ?? b.coverUrl ?? b.cover),
    durationMs: positive(b.duration),
    positionMs: positive(b.progress),
  });
}

function fromListenBrainzMetadata(metadata: unknown, source: NowPlayingSource): Track | null {
  const m = object(metadata);
  const info = object(m.additional_info);
  return track({
    source,
    title: text(m.track_name),
    artist: text(m.artist_name),
    album: text(m.release_name),
    durationMs: positive(info.duration_ms) ?? (positive(info.duration) ?? 0) * 1000,
  });
}

/** A `submit-listens` body. Only "playing now" says anything about now; finished listens do not. */
export function parseListenBrainzSubmit(body: unknown): Track | null | undefined {
  const b = object(body);
  if (b.listen_type !== 'playing_now') return undefined;
  return fromListenBrainzMetadata(object(list(b.payload)[0]).track_metadata, 'listenbrainz');
}

/** GET /1/user/<name>/playing-now */
export function parseListenBrainzPlayingNow(body: unknown): Track | null {
  const listen = list(object(object(body).payload).listens)[0];
  return listen ? fromListenBrainzMetadata(object(listen).track_metadata, 'listenbrainz') : null;
}

/** Subsonic getNowPlaying (Navidrome). Entries linger after playback stops, so old ones are
 * ignored. */
export function parseSubsonicNowPlaying(
  body: unknown,
  username: string,
  coverPath: (id: string) => string,
): Track | null {
  const response = object(object(body)['subsonic-response']);
  if (response.status !== 'ok') throw new Error('Subsonic server refused the request');
  const entries = list(object(response.nowPlaying).entry)
    .map(object)
    .filter((e) => String(e.username).toLowerCase() === username.toLowerCase())
    .filter((e) => Number(e.minutesAgo ?? 0) * 60 <= (positive(e.duration) ?? 600) + 60)
    .sort((a, b) => Number(a.minutesAgo ?? 0) - Number(b.minutesAgo ?? 0));
  const e = entries[0];
  if (!e) return null;
  return track({
    source: 'navidrome',
    title: text(e.title),
    artist: text(e.artist),
    album: text(e.album),
    coverUrl: typeof e.coverArt === 'string' ? coverPath(e.coverArt) : '',
  });
}

/** Spotify's currently-playing response. */
export function parseSpotify(body: unknown): Track | null {
  const b = object(body);
  const item = object(b.item);
  if (b.is_playing !== true) return null;
  const album = object(item.album);
  const show = object(item.show); // podcast episodes
  return track({
    source: 'spotify',
    title: text(item.name),
    artist:
      list(item.artists)
        .map((a) => text(object(a).name))
        .filter(Boolean)
        .join(', ') || text(show.name),
    album: text(album.name),
    coverUrl: webUrl(object(list(album.images ?? item.images)[0]).url),
    durationMs: positive(item.duration_ms),
    positionMs: positive(b.progress_ms),
  });
}

/** How long a pushed track stays up without being heard of again. */
export function trackTtlMs(t: Track, fallbackMs: number): number {
  if (!t.durationMs) return fallbackMs;
  const left = t.durationMs - (t.positionMs ?? 0) + 30_000;
  return Math.min(Math.max(left, 30_000), 60 * 60_000);
}
