/**
 * Shared between packages/tts/src/media.ts (validates before ever shelling out to yt-dlp — see
 * its own doc comment on why that matters) and core's song.request action step (the !songrequest
 * chat command), which needs the exact same check before it ever queues a request — no point
 * accepting into the queue (and reporting a queue position) something the TTS service is just
 * going to silently drop as "not a YouTube URL" once it actually tries to play it.
 */
const YOUTUBE_URL_PATTERN = /^https:\/\/(www\.|m\.|music\.)?(youtube\.com\/|youtu\.be\/)/;

export function isValidYoutubeUrl(url: string): boolean {
  return YOUTUBE_URL_PATTERN.test(url);
}
