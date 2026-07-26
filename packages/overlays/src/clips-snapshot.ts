/**
 * Merges the two clip sources the BRB/clips-overlay (D5) draws from — Twitch's own live Helix
 * clips (always landscape, fetched fresh via twitch-client.ts on every snapshot, never persisted)
 * and locally-uploaded files (clips.ts, persisted, streamer-tagged orientation) — into one
 * unified pool the overlay picks a random entry from. Kept as its own module (rather than folding
 * into clips.ts or http.ts) since it's the one piece that talks to BOTH clips.ts and
 * twitch-client.ts, and neither of those should depend on the other directly.
 */
import type { Database } from '@streamtool/db';
import { type ClipOrientation, clipFileUrl, listClipUploads } from './clips.js';
import { fetchTwitchTopClips } from './twitch-client.js';

export type ClipSource = 'twitch' | 'upload';

export interface ClipEntry {
  source: ClipSource;
  id: string;
  title: string;
  attribution: string;
  /** Twitch clips render via an <iframe embedUrl>; uploads render via a <video src=fileUrl>. The
   * overlay's script.js branches on `source` to pick the right element — see its own comment. */
  embedUrl?: string;
  fileUrl?: string;
  orientation: ClipOrientation | 'unknown'; // Twitch clips are always effectively horizontal, but
  // reported as 'unknown' here rather than hardcoding 'horizontal' — see script.js's rendering
  // note: object-fit:contain makes the true orientation irrelevant to correct rendering, so
  // there's no reason to assert a fact this module doesn't actually need to know for uploads
  // filtered OUT of the Twitch-clips fetch entirely (orientation filtering only ever narrows the
  // upload half, per clips.ts's own doc comment).
}

const DEFAULT_TWITCH_CLIP_LIMIT = 20;

export async function getClipPool(
  db: Database,
  orientationFilter?: ClipOrientation,
): Promise<ClipEntry[]> {
  const [uploads, twitchClips] = await Promise.all([
    listClipUploads(db, orientationFilter),
    // Twitch clips have no orientation to filter by (see above) — only fetched when the caller
    // isn't asking for a vertical-only pool, since a vertical-scene browser source has no use for
    // landscape Twitch clips at all.
    orientationFilter === 'vertical'
      ? Promise.resolve([])
      : fetchTwitchTopClips(DEFAULT_TWITCH_CLIP_LIMIT),
  ]);

  const uploadEntries: ClipEntry[] = uploads.map((u) => ({
    source: 'upload',
    id: String(u.id),
    title: u.name,
    attribution: 'uploaded clip',
    fileUrl: clipFileUrl(u.filePath),
    orientation: u.orientation as ClipOrientation,
  }));

  const twitchEntries: ClipEntry[] = twitchClips.map((c) => ({
    source: 'twitch',
    id: c.id,
    title: c.title,
    attribution: `clipped by ${c.creatorDisplayName}`,
    embedUrl: c.embedUrl,
    orientation: 'unknown',
  }));

  return [...uploadEntries, ...twitchEntries];
}
