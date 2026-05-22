/**
 * Wires the pure PlaybackQueue control flow to db/engines/audio/redis —
 * "resolving" an item's audio is the only place those concerns meet.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '@streamtool/db';
import type { Platform } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import {
  cacheAudioFile,
  contentTypeForFile,
  deleteCachedAudioFile,
  getAudioDurationMs,
  getAudioDurationMsFromFile,
  SFX_DIR,
} from './audio.js';
import { checkAndMarkCloudCooldown, reserveCloudCharacterBudget } from './cost-control.js';
import { fetchYoutubeAudio } from './media.js';
import type { QueueItem, ResolvedAudio } from './queue.js';
import { publishCommand } from './redis.js';
import type { EngineName } from './repo.js';
import * as repo from './repo.js';
import { getCachedEngine, getCachedTtsSettings } from './settings-cache.js';

interface TtsPayload {
  text?: string;
  platform?: Platform;
  userId?: string;
  voiceId?: string;
  engine?: EngineName;
}

interface SfxPayload {
  sfxId?: number;
}

interface MediaPayload {
  url?: string;
}

const CLOUD_ENGINES: ReadonlySet<EngineName> = new Set(['elevenlabs', 'azure', 'google']);

export function createAudioResolver(
  db: Database,
  publisher: Redis,
): (item: QueueItem) => Promise<ResolvedAudio> {
  return async (item) => {
    switch (item.type) {
      case 'tts':
        return resolveTts(db, item.payload as TtsPayload);
      case 'sfx':
        return resolveSfx(db, item.payload as SfxPayload);
      case 'media':
        return resolveMedia(publisher, item.payload as MediaPayload);
      default:
        throw new Error(`unknown queue item type "${item.type}"`);
    }
  };
}

async function resolveTts(db: Database, payload: TtsPayload): Promise<ResolvedAudio> {
  const text = payload.text?.trim();
  if (!text) throw new Error('tts item is missing text');

  const settings = await getCachedTtsSettings(db);
  let voiceId = payload.voiceId;
  let engineName: EngineName = payload.engine ?? settings.defaultEngine;

  if (!voiceId && payload.platform && payload.userId) {
    const profile = await repo.getVoiceProfile(db, payload.platform, payload.userId);
    if (profile) {
      voiceId = profile.voiceId;
      engineName = payload.engine ?? (profile.engine as EngineName);
    }
  }

  if (CLOUD_ENGINES.has(engineName)) {
    const withinCooldown =
      !payload.platform ||
      !payload.userId ||
      checkAndMarkCloudCooldown(settings.costControl, payload.platform, payload.userId);
    const withinBudget = reserveCloudCharacterBudget(settings.costControl, text.length);
    if (!withinCooldown || !withinBudget) {
      // Cost control, not content moderation — still speak it, just on the
      // free local engine instead of silently dropping the message/alert.
      engineName = 'piper';
      voiceId = undefined;
    }
  }

  const engine = await getCachedEngine(db, engineName);
  const { audio, contentType } = await engine.synthesize(text, voiceId);
  const durationMs = await getAudioDurationMs(audio, contentType);
  const filename = await cacheAudioFile(crypto.randomUUID(), contentType, audio);
  return {
    url: `/audio/${filename}`,
    contentType,
    durationMs,
    cleanup: () => deleteCachedAudioFile(filename),
  };
}

async function resolveSfx(db: Database, payload: SfxPayload): Promise<ResolvedAudio> {
  const sfxId = Number(payload.sfxId);
  const row = await repo.getSfx(db, sfxId);
  if (!row) throw new Error(`sfx ${sfxId} not found in library`);

  const contentType = contentTypeForFile(row.filePath);
  const durationMs =
    row.durationMs ??
    (await getAudioDurationMs(await readFile(join(SFX_DIR, row.filePath)), contentType));
  // No cleanup — SFX files are the persisted library, not a playback cache entry.
  return { url: `/sfx-files/${encodeURIComponent(row.filePath)}`, contentType, durationMs };
}

async function resolveMedia(publisher: Redis, payload: MediaPayload): Promise<ResolvedAudio> {
  const url = payload.url?.trim();
  if (!url) throw new Error('media item is missing url');

  const media = await fetchYoutubeAudio(url);
  const durationMs = await getAudioDurationMsFromFile(media.filePath);

  // Overlays' commands.ts only accepts type: 'overlay.trigger' and fans out
  // by payload.overlay — 'media-request' is the built-in overlay for this.
  // (Also: this fetches the audio for our own playback queue while the
  // overlay separately renders the video via a YouTube IFrame — intentional
  // per spec, the bot speaks/plays audio through its normal single queue
  // while the overlay is the visual.)
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: {
      overlay: 'media-request',
      type: 'media.play',
      data: { url, title: media.title, thumbnail: media.thumbnail },
    },
  });

  return {
    url: `/audio/${media.filename}`,
    contentType: media.contentType,
    durationMs,
    cleanup: () => deleteCachedAudioFile(media.filename),
  };
}
