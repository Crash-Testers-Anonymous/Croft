/**
 * Uploaded images, sounds and short videos for overlay settings. Files live in an `assets` folder
 * on the clips volume (so they survive restarts without a new volume); rows in overlay_assets.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { type Database, overlayAssets } from '@streamtool/db';
import { desc, eq } from 'drizzle-orm';
import { CLIPS_DIR } from './clips.js';
import type { AssetKind } from './settings-schema.js';

export const ASSETS_DIR = join(CLIPS_DIR, 'assets');

const MB = 1024 * 1024;
export const ASSET_LIMITS: Record<AssetKind, number> = {
  image: 10 * MB,
  sound: 10 * MB,
  video: 50 * MB,
};
export const MAX_ASSET_BYTES = Math.max(...Object.values(ASSET_LIMITS));

export class AssetError extends Error {
  constructor(
    message: string,
    public status = 415,
  ) {
    super(message);
  }
}

const at = (buf: Buffer, offset: number, text: string) =>
  buf.toString('latin1', offset, offset + text.length) === text;

/** The file's own leading bytes must match its extension. SVG is left out: it can run scripts. */
const TYPES: Record<string, { kind: AssetKind; matches: (b: Buffer) => boolean }> = {
  '.png': { kind: 'image', matches: (b) => at(b, 0, '\x89PNG') },
  '.jpg': { kind: 'image', matches: (b) => at(b, 0, '\xff\xd8\xff') },
  '.jpeg': { kind: 'image', matches: (b) => at(b, 0, '\xff\xd8\xff') },
  '.gif': { kind: 'image', matches: (b) => at(b, 0, 'GIF8') },
  '.webp': { kind: 'image', matches: (b) => at(b, 0, 'RIFF') && at(b, 8, 'WEBP') },
  '.wav': { kind: 'sound', matches: (b) => at(b, 0, 'RIFF') && at(b, 8, 'WAVE') },
  '.ogg': { kind: 'sound', matches: (b) => at(b, 0, 'OggS') },
  '.mp3': {
    kind: 'sound',
    matches: (b) => at(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  },
  '.webm': { kind: 'video', matches: (b) => at(b, 0, '\x1a\x45\xdf\xa3') },
  '.mp4': { kind: 'video', matches: (b) => at(b, 4, 'ftyp') },
};

export function checkAsset(originalName: string, data: Buffer): { kind: AssetKind; ext: string } {
  const ext = extname(originalName).toLowerCase();
  const type = Object.hasOwn(TYPES, ext) ? TYPES[ext] : undefined;
  if (!type) throw new AssetError(`unsupported file type "${ext || '(none)'}"`);
  if (!type.matches(data)) throw new AssetError(`this file is not really a ${ext.slice(1)} file`);
  const limit = ASSET_LIMITS[type.kind];
  if (data.length > limit) {
    throw new AssetError(`${type.kind} files can be at most ${limit / MB}MB`, 413);
  }
  return { kind: type.kind, ext };
}

export async function createAsset(db: Database, originalName: string, data: Buffer) {
  const { kind, ext } = checkAsset(originalName, data);
  const fileName = `${randomUUID()}${ext}`;
  await mkdir(ASSETS_DIR, { recursive: true });
  await writeFile(join(ASSETS_DIR, fileName), data);
  const [row] = await db
    .insert(overlayAssets)
    .values({ name: originalName.slice(0, 255), fileName, kind, size: data.length })
    .returning();
  return row;
}

export function listAssets(db: Database) {
  return db.select().from(overlayAssets).orderBy(desc(overlayAssets.id));
}

export async function deleteAsset(db: Database, id: number): Promise<boolean> {
  const [row] = await db.delete(overlayAssets).where(eq(overlayAssets.id, id)).returning();
  if (!row) return false;
  await rm(join(ASSETS_DIR, row.fileName), { force: true }).catch(() => {});
  return true;
}
