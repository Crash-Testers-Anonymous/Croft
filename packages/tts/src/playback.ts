/**
 * Wires the pure PlaybackQueue control flow to db/engines/audio/redis —
 * "resolving" an item's audio is the only place those concerns meet.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '@streamtool/db';
import type { Platform } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { cacheAudioFile, contentTypeForFile, getAudioDurationMs, SFX_DIR } from './audio.js';
import { resolveEngine } from './engines/index.js';
import { fetchYoutubeAudio } from './media.js';
import type { QueueItem, ResolvedAudio } from './queue.js';
import { publishCommand } from './redis.js';
import type { EngineName } from './repo.js';
import * as repo from './repo.js';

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

  const settings = await repo.getTtsSettings(db);
  let voiceId = payload.voiceId;
  let engineName: EngineName = payload.engine ?? settings.defaultEngine;

  if (!voiceId && payload.platform && payload.userId) {
    const profile = await repo.getVoiceProfile(db, payload.platform, payload.userId);
    if (profile) {
      voiceId = profile.voiceId;
      engineName = payload.engine ?? (profile.engine as EngineName);
    }
  }

  const engine = await resolveEngine(db, engineName);
  const { audio, contentType } = await engine.synthesize(text, voiceId);
  const durationMs = await getAudioDurationMs(audio, contentType);
  const filename = await cacheAudioFile(crypto.randomUUID(), contentType, audio);
  return { url: `/audio/${filename}`, contentType, durationMs };
}

async function resolveSfx(db: Database, payload: SfxPayload): Promise<ResolvedAudio> {
  const sfxId = Number(payload.sfxId);
  const row = await repo.getSfx(db, sfxId);
  if (!row) throw new Error(`sfx ${sfxId} not found in library`);

  const contentType = contentTypeForFile(row.filePath);
  const durationMs =
    row.durationMs ??
    (await getAudioDurationMs(await readFile(join(SFX_DIR, row.filePath)), contentType));
  return { url: `/sfx-files/${encodeURIComponent(row.filePath)}`, contentType, durationMs };
}

async function resolveMedia(publisher: Redis, payload: MediaPayload): Promise<ResolvedAudio> {
  const url = payload.url?.trim();
  if (!url) throw new Error('media item is missing url');

  const media = await fetchYoutubeAudio(url);
  const durationMs = await getAudioDurationMs(media.audio, media.contentType);
  const filename = await cacheAudioFile(crypto.randomUUID(), media.contentType, media.audio);

  // Overlays isn't built yet as of this phase — publishing cleanly with
  // nothing subscribed is expected, same convention as core's dispatch.ts.
  await publishCommand(publisher, {
    target: 'overlays',
    type: 'media.play',
    payload: { url, title: media.title, thumbnail: media.thumbnail },
  });

  return { url: `/audio/${filename}`, contentType: media.contentType, durationMs };
}
