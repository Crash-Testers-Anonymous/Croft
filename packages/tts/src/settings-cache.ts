/**
 * Short-lived in-memory cache for settings/engine credentials — without it,
 * every queued item (chat TTS alone can be one per chat message) re-reads
 * and re-decrypts the same integrations rows from Postgres. Invalidated
 * explicitly by http.ts on any settings/credentials write, so staleness is
 * bounded by CACHE_TTL_MS even if an invalidation call is ever missed.
 */
import type { Database } from '@streamtool/db';
import type { TtsEngine } from './engines/index.js';
import { resolveEngine as resolveEngineUncached } from './engines/index.js';
import type { EngineName, TtsSettings } from './repo.js';
import * as repo from './repo.js';

const CACHE_TTL_MS = 30_000;

let settingsCache: { value: TtsSettings; expiresAt: number } | null = null;
const engineCache = new Map<EngineName, { engine: TtsEngine; expiresAt: number }>();

export function invalidateSettingsCache(): void {
  settingsCache = null;
}

export function invalidateEngineCache(name?: EngineName): void {
  if (name) engineCache.delete(name);
  else engineCache.clear();
}

export async function getCachedTtsSettings(db: Database): Promise<TtsSettings> {
  if (settingsCache && settingsCache.expiresAt > Date.now()) return settingsCache.value;
  const value = await repo.getTtsSettings(db);
  settingsCache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

export async function getCachedEngine(db: Database, name: EngineName): Promise<TtsEngine> {
  const cached = engineCache.get(name);
  if (cached && cached.expiresAt > Date.now()) return cached.engine;
  const engine = await resolveEngineUncached(db, name);
  engineCache.set(name, { engine, expiresAt: Date.now() + CACHE_TTL_MS });
  return engine;
}
