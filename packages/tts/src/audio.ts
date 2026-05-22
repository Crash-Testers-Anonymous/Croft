/**
 * Audio file storage + duration probing. SFX uploads live under SFX_DIR (a
 * mounted volume — see docker-compose.yml's sfx-data mount — so the library
 * survives container restarts). Synthesized TTS/media audio is a transient
 * playback artifact and lives under AUDIO_CACHE_DIR, container-local.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { parseBuffer } from 'music-metadata';

export const SFX_DIR = process.env.SFX_DIR ?? '/repo/packages/tts/sfx';
export const AUDIO_CACHE_DIR = process.env.AUDIO_CACHE_DIR ?? '/repo/packages/tts/audio';

/** Used when duration probing fails (corrupt/unrecognized audio) — long enough to be audible, short enough not to stall the queue. */
const FALLBACK_DURATION_MS = 4000;

export async function ensureAudioDirs(): Promise<void> {
  await mkdir(SFX_DIR, { recursive: true });
  await mkdir(AUDIO_CACHE_DIR, { recursive: true });
}

export function extForContentType(contentType: string): string {
  return contentType === 'audio/wav' ? 'wav' : 'mp3';
}

export async function cacheAudioFile(
  id: string,
  contentType: string,
  audio: Buffer,
): Promise<string> {
  const filename = `${id}.${extForContentType(contentType)}`;
  await writeFile(join(AUDIO_CACHE_DIR, filename), audio);
  return filename;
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

/** For files already on disk (SFX library entries) — content type inferred from extension. */
export function contentTypeForFile(filePath: string): string {
  return extname(filePath).toLowerCase() === '.wav' ? 'audio/wav' : 'audio/mpeg';
}
