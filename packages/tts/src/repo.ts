/**
 * Thin query helpers over packages/db — settings/credentials live in the
 * shared `integrations` table (config name-spaced by row name, e.g.
 * 'tts' for general settings, 'tts-elevenlabs'/'tts-azure'/'tts-google' for
 * cloud engine credentials) so the Dashboard's existing Integrations UI can
 * manage them without a TTS-specific settings table.
 */
import { type Database, schema } from '@streamtool/db';
import { decryptSecret, encryptSecret, type Platform, type UserLevel } from '@streamtool/shared';
import { and, eq } from 'drizzle-orm';

export interface ChatTtsSettings {
  enabled: boolean;
  minUserLevel: UserLevel;
  blockedWords: string[];
  maxMessageLength: number;
  /** If set, only these platforms get chat TTS; unset means all platforms. */
  platforms?: Platform[];
}

export type EngineName = 'piper' | 'elevenlabs' | 'azure' | 'google';

export interface CostControlSettings {
  /** Total characters billed engines (elevenlabs/azure/google) may synthesize per UTC day before falling back to piper. 0 = unlimited. */
  dailyCloudCharacterBudget: number;
  /** Minimum time between cloud-engine speaks for the same platform+userId — protects the daily budget from one user's chat spam. 0 = no cooldown. */
  perUserCloudCooldownMs: number;
}

export interface TtsSettings {
  defaultEngine: EngineName;
  chatTts: ChatTtsSettings;
  costControl: CostControlSettings;
}

const DEFAULT_SETTINGS: TtsSettings = {
  defaultEngine: 'piper',
  chatTts: {
    enabled: false,
    minUserLevel: 'everyone',
    blockedWords: [],
    maxMessageLength: 200,
  },
  costControl: {
    dailyCloudCharacterBudget: 20_000,
    perUserCloudCooldownMs: 15_000,
  },
};

export async function getTtsSettings(db: Database): Promise<TtsSettings> {
  const config = await getIntegrationConfig(db, 'tts');
  if (!config) return DEFAULT_SETTINGS;
  return {
    defaultEngine: (config.defaultEngine as EngineName) ?? DEFAULT_SETTINGS.defaultEngine,
    chatTts: { ...DEFAULT_SETTINGS.chatTts, ...(config.chatTts as Partial<ChatTtsSettings>) },
    costControl: {
      ...DEFAULT_SETTINGS.costControl,
      ...(config.costControl as Partial<CostControlSettings>),
    },
  };
}

export async function saveTtsSettings(db: Database, settings: TtsSettings): Promise<void> {
  const config = settings as unknown as Record<string, unknown>;
  await db
    .insert(schema.integrations)
    .values({ name: 'tts', enabled: true, config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { config, enabled: true, updatedAt: new Date() },
    });
}

export async function getIntegrationConfig(
  db: Database,
  name: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, name))
    .limit(1);
  return row?.config ?? null;
}

/** Reads `integrations.config[key]` for `name` and decrypts it — every cloud engine's API key is stored this way. */
export async function getDecryptedCredential(
  db: Database,
  integrationName: string,
  key: string,
): Promise<string | undefined> {
  const config = await getIntegrationConfig(db, integrationName);
  const raw = config?.[key];
  return typeof raw === 'string' && raw ? decryptSecret(raw) : undefined;
}

export async function saveIntegrationCredential(
  db: Database,
  integrationName: string,
  config: Record<string, unknown>,
): Promise<void> {
  // An empty field means "leave it as it is": a saved key is never shown, so it cannot be sent back.
  const given = Object.fromEntries(Object.entries(config).filter(([, value]) => value !== ''));
  if (typeof given.apiKey === 'string') given.apiKey = encryptSecret(given.apiKey);
  const stored = { ...(await getIntegrationConfig(db, integrationName)), ...given };
  await db
    .insert(schema.integrations)
    .values({ name: integrationName, enabled: true, config: stored })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { config: stored, enabled: true, updatedAt: new Date() },
    });
}

// --- Song requests ---

/** Takes a song request off the list. Without an id: every one that still waits, because the queue
 * is in memory and starts empty. */
export async function endSongRequest(
  db: Database,
  status: 'played' | 'rejected',
  id?: unknown,
): Promise<void> {
  if (id !== undefined && !Number.isInteger(id)) return;
  await db
    .update(schema.songRequests)
    .set({ status })
    .where(
      and(
        eq(schema.songRequests.status, 'queued'),
        id === undefined ? undefined : eq(schema.songRequests.id, id as number),
      ),
    );
}

// --- Voice profiles (per platform+userId) ---

export async function getVoiceProfile(db: Database, platform: Platform, userId: string) {
  const [row] = await db
    .select()
    .from(schema.voiceProfiles)
    .where(
      and(eq(schema.voiceProfiles.platform, platform), eq(schema.voiceProfiles.userId, userId)),
    )
    .limit(1);
  return row ?? null;
}

export async function listVoiceProfiles(db: Database) {
  return db.select().from(schema.voiceProfiles);
}

export async function upsertVoiceProfile(
  db: Database,
  input: {
    platform: Platform;
    userId: string;
    username?: string;
    engine: EngineName;
    voiceId: string;
  },
) {
  const [row] = await db
    .insert(schema.voiceProfiles)
    .values({ ...input, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [schema.voiceProfiles.platform, schema.voiceProfiles.userId],
      set: {
        username: input.username,
        engine: input.engine,
        voiceId: input.voiceId,
        updatedAt: new Date(),
      },
    })
    .returning();
  return row;
}

export async function deleteVoiceProfile(db: Database, id: number): Promise<boolean> {
  const [row] = await db
    .delete(schema.voiceProfiles)
    .where(eq(schema.voiceProfiles.id, id))
    .returning();
  return Boolean(row);
}

// --- SFX library ---

export async function listSfx(db: Database) {
  return db.select().from(schema.sfxLibrary);
}

export async function getSfx(db: Database, id: number) {
  const [row] = await db
    .select()
    .from(schema.sfxLibrary)
    .where(eq(schema.sfxLibrary.id, id))
    .limit(1);
  return row ?? null;
}

export async function createSfx(
  db: Database,
  input: { name: string; filePath: string; durationMs?: number },
) {
  const [row] = await db.insert(schema.sfxLibrary).values(input).returning();
  return row;
}

export async function deleteSfx(db: Database, id: number) {
  const [row] = await db.delete(schema.sfxLibrary).where(eq(schema.sfxLibrary.id, id)).returning();
  return row ?? null;
}

// --- Queue history ---

export async function recordHistory(
  db: Database,
  itemType: 'tts' | 'sfx' | 'media',
  payload: Record<string, unknown>,
): Promise<void> {
  await db.insert(schema.ttsQueueHistory).values({ itemType, payload });
}
