/**
 * YouTube media playback (spec's "Media Playback" feature) — fetches audio
 * via yt-dlp, run as a child_process in the container (see Dockerfile).
 * Downloads straight into AUDIO_CACHE_DIR rather than buffering in memory:
 * a long video is hundreds of MB, and a few concurrent fetches would OOM
 * the container if held as Buffers.
 */
import { spawn } from 'node:child_process';
import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
// Restricts what reaches the yt-dlp child_process argv below. Without this, a crafted "URL"
// starting with "-" would be parsed as a yt-dlp flag instead of a URL (spawn's argv array avoids
// shell injection, but not flag injection into the target program itself), and this feature is
// YouTube-only per spec regardless. Lives in @streamtool/shared, re-exported here, so core's
// song.request action step (the !songrequest chat command) can run the exact same check before
// ever queuing a request, instead of duplicating the regex.
import { isValidYoutubeUrl } from '@streamtool/shared/youtube-url';
import { AUDIO_CACHE_DIR } from './audio.js';

export { isValidYoutubeUrl };

const YTDLP_BIN = process.env.YTDLP_BIN ?? 'yt-dlp';
const INFO_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
/** Caps runaway stdout/stderr accumulation from a misbehaving/malicious yt-dlp invocation. */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
/** Refuses to fetch anything longer than this — keeps a single request from tying up the queue/disk. */
const MAX_DURATION_SECONDS = 600;
const MAX_FILESIZE = '50M';

export interface FetchedMedia {
  /** Absolute path under AUDIO_CACHE_DIR — caller owns deleting it once playback finishes. */
  filePath: string;
  filename: string;
  contentType: string;
  title: string;
  thumbnail?: string;
}

export async function fetchYoutubeAudio(url: string): Promise<FetchedMedia> {
  if (!isValidYoutubeUrl(url)) {
    throw new Error(`refusing to fetch non-YouTube URL: ${url}`);
  }

  const infoJson = await runYtDlp(['-J', '--no-playlist', url], INFO_TIMEOUT_MS);
  const info = JSON.parse(infoJson) as { title?: string; thumbnail?: string; duration?: number };
  if (typeof info.duration === 'number' && info.duration > MAX_DURATION_SECONDS) {
    throw new Error(
      `video is ${Math.round(info.duration)}s, longer than the ${MAX_DURATION_SECONDS}s cap`,
    );
  }

  const id = crypto.randomUUID();
  const outputTemplate = join(AUDIO_CACHE_DIR, `${id}.download.%(ext)s`);
  await runYtDlp(
    [
      '--no-playlist',
      '-x',
      '--audio-format',
      'mp3',
      '--max-filesize',
      MAX_FILESIZE,
      '--match-filter',
      `duration <= ${MAX_DURATION_SECONDS}`,
      '-o',
      outputTemplate,
      url,
    ],
    DOWNLOAD_TIMEOUT_MS,
  );

  const entries = await readdir(AUDIO_CACHE_DIR);
  const downloaded = entries.find((f) => f.startsWith(`${id}.download.`) && f.endsWith('.mp3'));
  if (!downloaded) throw new Error('yt-dlp did not produce an mp3 file');

  const filename = `${id}.mp3`;
  const filePath = join(AUDIO_CACHE_DIR, filename);
  await rename(join(AUDIO_CACHE_DIR, downloaded), filePath);

  return {
    filePath,
    filename,
    contentType: 'audio/mpeg',
    title: info.title ?? url,
    thumbnail: info.thumbnail,
  };
}

function runYtDlp(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(YTDLP_BIN, args, { timeout: timeoutMs, killSignal: 'SIGKILL' });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    proc.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString();
      else truncated = true;
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString();
    });
    proc.on('error', (err) => reject(new Error(`failed to spawn yt-dlp: ${err.message}`)));
    proc.on('close', (code, signal) => {
      if (signal === 'SIGKILL') {
        reject(new Error(`yt-dlp timed out after ${timeoutMs}ms and was killed`));
        return;
      }
      if (code === 0 && !truncated) {
        resolve(stdout);
        return;
      }
      reject(
        new Error(
          `yt-dlp exited with code ${code}${truncated ? ' (output truncated)' : ''}: ${stderr.trim().slice(0, 2000)}`,
        ),
      );
    });
  });
}
