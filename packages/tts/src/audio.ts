/**
 * Audio file storage + duration probing. SFX uploads live under SFX_DIR (a
 * mounted volume — see docker-compose.yml's sfx-data mount — so the library
 * survives container restarts). Synthesized TTS/media audio is a transient
 * playback artifact and lives under AUDIO_CACHE_DIR, container-local.
 */
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { parseBuffer, parseFile } from 'music-metadata';

export const SFX_DIR = process.env.SFX_DIR ?? '/repo/packages/tts/sfx';
export const AUDIO_CACHE_DIR = process.env.AUDIO_CACHE_DIR ?? '/repo/packages/tts/audio';

/** Used when duration probing fails (corrupt/unrecognized audio) — long enough to be audible, short enough not to stall the queue. */
const FALLBACK_DURATION_MS = 4000;

/** Cache files older than this at startup are orphans (crash before cleanup ran, a lost race) — swept on boot rather than left to grow forever. */
const ORPHAN_SWEEP_AGE_MS = 60 * 60 * 1000;

export async function ensureAudioDirs(): Promise<void> {
  await mkdir(SFX_DIR, { recursive: true });
  await mkdir(AUDIO_CACHE_DIR, { recursive: true });
}

/** Deletes any AUDIO_CACHE_DIR file older than ORPHAN_SWEEP_AGE_MS. Each queue item's own cleanup() should already remove its file; this only catches crashes/lost races. */
export async function sweepOrphanedCacheFiles(): Promise<void> {
  const cutoff = Date.now() - ORPHAN_SWEEP_AGE_MS;
  let entries: string[];
  try {
    entries = await readdir(AUDIO_CACHE_DIR);
  } catch {
    return;
  }
  for (const name of entries) {
    const path = join(AUDIO_CACHE_DIR, name);
    try {
      const info = await stat(path);
      if (info.isFile() && info.mtimeMs < cutoff) await rm(path, { force: true });
    } catch {
      // best-effort — a file that vanished between readdir and stat isn't a problem
    }
  }
}

export function extForContentType(contentType: string): string {
  return contentType === 'audio/wav' ? 'wav' : 'mp3';
}

export function audioCachePath(
  id: string,
  contentType: string,
): { path: string; filename: string } {
  const filename = `${id}.${extForContentType(contentType)}`;
  return { path: join(AUDIO_CACHE_DIR, filename), filename };
}

export async function cacheAudioFile(
  id: string,
  contentType: string,
  audio: Buffer,
): Promise<string> {
  const { path, filename } = audioCachePath(id, contentType);
  await writeFile(path, audio);
  return filename;
}

/** Deletes a file previously written under AUDIO_CACHE_DIR by filename — never touches SFX_DIR (the persisted library). */
export async function deleteCachedAudioFile(filename: string): Promise<void> {
  await rm(join(AUDIO_CACHE_DIR, filename), { force: true });
}

export async function getAudioDurationMs(audio: Buffer, contentType: string): Promise<number> {
  try {
    const metadata = await parseBuffer(audio, { mimeType: contentType, size: audio.length });
    const seconds = metadata.format.duration;
    return seconds && seconds > 0 ? Math.round(seconds * 1000) : FALLBACK_DURATION_MS;
  } catch {
    return FALLBACK_DURATION_MS;
  }
}

/** Same as getAudioDurationMs but probes a file already on disk — avoids reading a large media file into memory just to measure it. */
export async function getAudioDurationMsFromFile(filePath: string): Promise<number> {
  try {
    const metadata = await parseFile(filePath);
    const seconds = metadata.format.duration;
    return seconds && seconds > 0 ? Math.round(seconds * 1000) : FALLBACK_DURATION_MS;
  } catch {
    return FALLBACK_DURATION_MS;
  }
}

/** For files already on disk (SFX library entries) — content type inferred from extension. */
export function contentTypeForFile(filePath: string): string {
  return extname(filePath).toLowerCase() === '.wav' ? 'audio/wav' : 'audio/mpeg';
}
