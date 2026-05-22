/**
 * YouTube media playback (spec's "Media Playback" feature) — fetches audio
 * via yt-dlp, run as a child_process in the container (see Dockerfile).
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const YTDLP_BIN = process.env.YTDLP_BIN ?? 'yt-dlp';

// Restricts what reaches the yt-dlp child_process argv. Without this, a
// crafted "URL" starting with "-" would be parsed as a yt-dlp flag instead
// of a URL (spawn's argv array avoids shell injection, but not flag
// injection into the target program itself), and this feature is YouTube-only
// per spec regardless.
const YOUTUBE_URL_PATTERN = /^https:\/\/(www\.|m\.|music\.)?(youtube\.com\/|youtu\.be\/)/;

export function isValidYoutubeUrl(url: string): boolean {
  return YOUTUBE_URL_PATTERN.test(url);
}

export interface FetchedMedia {
  audio: Buffer;
  contentType: string;
  title: string;
  thumbnail?: string;
}

export async function fetchYoutubeAudio(url: string): Promise<FetchedMedia> {
  if (!isValidYoutubeUrl(url)) {
    throw new Error(`refusing to fetch non-YouTube URL: ${url}`);
  }

  const dir = await mkdtemp(join(tmpdir(), 'ytdlp-'));
  try {
    const infoJson = await runYtDlp(['-J', '--no-playlist', url]);
    const info = JSON.parse(infoJson) as { title?: string; thumbnail?: string };

    await runYtDlp([
      '--no-playlist',
      '-x',
      '--audio-format',
      'mp3',
      '-o',
      join(dir, 'audio.%(ext)s'),
      url,
    ]);
    const files = await readdir(dir);
    const audioFile = files.find((f) => f.endsWith('.mp3'));
    if (!audioFile) throw new Error('yt-dlp did not produce an mp3 file');
    const audio = await readFile(join(dir, audioFile));
    return {
      audio,
      contentType: 'audio/mpeg',
      title: info.title ?? url,
      thumbnail: info.thumbnail,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runYtDlp(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(YTDLP_BIN, args);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => reject(new Error(`failed to spawn yt-dlp: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`yt-dlp exited with code ${code}: ${stderr.trim()}`));
    });
  });
}
