/**
 * Locally-uploaded clip storage for the BRB/clips-filler overlay (D5). Same "mounted volume,
 * survives container restarts" convention as packages/tts/src/audio.ts's SFX_DIR — uploaded clip
 * files live under CLIPS_DIR, a dedicated volume (see docker-compose.yml's clips-data mount),
 * kept entirely separate from the twitch service's live Helix clip fetch (see
 * packages/twitch/src/api.ts's getTopClips) — Twitch clips are never persisted here, only local
 * uploads are.
 *
 * `orientation` is a streamer-supplied tag at upload time (not probed from the file — see
 * schema.ts's clipUploads comment for why), used purely as a filter so a streamer running
 * separate horizontal/vertical OBS scenes can point each scene's clips-overlay browser source at
 * only the matching pool via `?orientation=horizontal|vertical`. The overlay itself renders
 * either orientation correctly regardless (object-fit: contain, centered) — this is a curation
 * knob, not a rendering requirement.
 */
import { mkdir, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { clipUploads, type Database } from '@streamtool/db';
import { recordClipCreated } from '@streamtool/shared';
import { eq } from 'drizzle-orm';

export const CLIPS_DIR = process.env.CLIPS_DIR ?? '/repo/packages/overlays/clips';

export const ALLOWED_CLIP_EXTENSIONS = new Set(['.mp4', '.webm', '.mov']);

export type ClipOrientation = 'horizontal' | 'vertical';

export function isValidOrientation(value: unknown): value is ClipOrientation {
  return value === 'horizontal' || value === 'vertical';
}

export async function ensureClipsDir(): Promise<void> {
  await mkdir(CLIPS_DIR, { recursive: true });
}

export function clipFileUrl(filePath: string): string {
  return `/overlays/clips/files/${encodeURIComponent(filePath)}`;
}

export async function listClipUploads(
  db: Database,
  orientation?: ClipOrientation,
): Promise<(typeof clipUploads.$inferSelect)[]> {
  if (orientation) {
    return db.select().from(clipUploads).where(eq(clipUploads.orientation, orientation));
  }
  return db.select().from(clipUploads);
}

export async function createClipUpload(
  db: Database,
  input: {
    name: string;
    filePath: string;
    orientation: ClipOrientation;
    durationMs: number | null;
  },
): Promise<typeof clipUploads.$inferSelect> {
  const [row] = await db.insert(clipUploads).values(input).returning();
  recordClipCreated(input.orientation);
  return row;
}

/** Deletes both the DB row and the underlying file — mirrors packages/tts/src/repo.ts's
 * deleteSfx pairing with deleteCachedAudioFile, except here the file removal is best-effort
 * (a manually-deleted file on disk shouldn't block removing the now-orphaned DB row). */
export async function deleteClipUpload(db: Database, id: number): Promise<boolean> {
  const [row] = await db.delete(clipUploads).where(eq(clipUploads.id, id)).returning();
  if (!row) return false;
  await rm(join(CLIPS_DIR, row.filePath), { force: true }).catch(() => {});
  return true;
}

export function clipUploadFilename(originalName: string): string {
  const ext = extname(originalName).toLowerCase();
  return `${crypto.randomUUID()}${ext}`;
}
