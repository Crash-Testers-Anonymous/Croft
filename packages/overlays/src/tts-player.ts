/**
 * The playback sink for the tts service's queue: the `tts-player` overlay. A browser source can
 * reach overlays but not tts, so this relays "what is playing", proxies the audio file, and passes
 * the player's "I finished it" back so the queue advances on a real ack.
 */
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

export const TTS_PLAYER_OVERLAY = 'tts-player';

const REQUEST_TIMEOUT_MS = 8_000;
const MEDIA_TIMEOUT_MS = 120_000;
const MEDIA_KINDS = new Set(['audio', 'sfx-files']);

const ttsUrl = () => process.env.TTS_URL ?? 'http://tts:4005';
const authHeaders = (): Record<string, string> =>
  process.env.SERVICE_TOKEN ? { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } : {};

export interface PlayerItem {
  id: string;
  /** "<audio|sfx-files>/<filename>", relative to /overlays/tts-player/media/. */
  media: string;
  /** What is being said. Not for songs and sound effects. */
  text?: string;
}

/** Reduces tts's NowPlaying to what the player needs: of the payload only the words that are heard
 * anyway, never who wrote them. */
export function toPlayerItem(current: unknown): PlayerItem | null {
  const now = current as
    | {
        item?: { id?: unknown; type?: unknown; payload?: { text?: unknown } };
        audioUrl?: unknown;
      }
    | null
    | undefined;
  if (typeof now?.item?.id !== 'string' || typeof now.audioUrl !== 'string') return null;
  const said = now.item.type === 'tts' ? now.item.payload?.text : undefined;
  return {
    id: now.item.id,
    media: now.audioUrl.replace(/^\//, ''),
    ...(typeof said === 'string' && said ? { text: said } : {}),
  };
}

export async function fetchCurrentItem(): Promise<PlayerItem | null> {
  const res = await fetch(`${ttsUrl()}/queue`, {
    headers: authHeaders(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`tts GET /queue: HTTP ${res.status}`);
  return toPlayerItem(((await res.json()) as { current?: unknown }).current);
}

export async function ackPlayed(id: string): Promise<boolean> {
  const res = await fetch(`${ttsUrl()}/queue/ack`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ id }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`tts POST /queue/ack: HTTP ${res.status}`);
  return ((await res.json()) as { advanced?: boolean }).advanced === true;
}

/** Returns null for anything that is not a plain filename in one of tts's two audio roots. */
export async function fetchMedia(
  kind: string,
  filename: string,
  range: string | undefined,
): Promise<{ status: number; headers: Record<string, string>; body: Readable | null } | null> {
  if (!MEDIA_KINDS.has(kind) || /[/\\]/.test(filename) || /^\.\.?$/.test(filename)) return null;
  const res = await fetch(`${ttsUrl()}/${kind}/${encodeURIComponent(filename)}`, {
    headers: range ? { range } : {},
    signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
  });
  const headers: Record<string, string> = {};
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = res.headers.get(name);
    if (value) headers[name] = value;
  }
  return {
    status: res.status,
    headers,
    body: res.body ? Readable.fromWeb(res.body as ReadableStream) : null,
  };
}
