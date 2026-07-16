/**
 * Reads/writes the `integrations` table (one row per named integration,
 * `config` jsonb holds that integration's settings). Secret fields inside
 * config are encrypted at rest — each integration module declares which of
 * its own config keys are secret, since only it knows its shape. A key of
 * the form `arrKey[].field` reaches into an array of objects (e.g. Discord's
 * `webhooks[].url`) rather than a top-level string.
 */
import { type Database, schema } from '@streamtool/db';
import { decryptSecret, encryptSecret } from '@streamtool/shared/crypto';
import { eq } from 'drizzle-orm';

export interface IntegrationRow {
  enabled: boolean;
  config: Record<string, unknown>;
}

export async function getIntegrationRow(
  db: Database,
  name: string,
): Promise<IntegrationRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, name))
    .limit(1);
  return row ? { enabled: row.enabled, config: row.config } : undefined;
}

export async function upsertIntegrationRow(
  db: Database,
  name: string,
  patch: Partial<IntegrationRow>,
): Promise<void> {
  const existing = await getIntegrationRow(db, name);
  const merged: IntegrationRow = {
    enabled: patch.enabled ?? existing?.enabled ?? false,
    config: { ...existing?.config, ...patch.config },
  };
  await db
    .insert(schema.integrations)
    .values({ name, enabled: merged.enabled, config: merged.config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { enabled: merged.enabled, config: merged.config, updatedAt: new Date() },
    });
}

const ARRAY_PATH = /^(\w+)\[\]\.(\w+)$/;

function transformField(
  config: Record<string, unknown>,
  key: string,
  transform: (value: string) => string,
): void {
  const arrayMatch = key.match(ARRAY_PATH);
  if (arrayMatch) {
    const [, arrKey, field] = arrayMatch;
    const arr = config[arrKey];
    if (!Array.isArray(arr)) return;
    config[arrKey] = arr.map((item) => {
      if (!item || typeof item !== 'object' || typeof item[field] !== 'string' || !item[field]) {
        return item;
      }
      return { ...item, [field]: transform(item[field]) };
    });
    return;
  }
  const value = config[key];
  if (typeof value === 'string' && value.length > 0) {
    config[key] = transform(value);
  }
}

/** Decrypts the given keys of `config` (returns a new object), skipping keys that are absent or already empty. */
export function decryptFields(
  config: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const out = { ...config };
  for (const key of keys) transformField(out, key, decryptSecret);
  return out;
}

/** Encrypts the given keys of `config` (returns a new object) before persisting. */
export function encryptFields(
  config: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const out = { ...config };
  for (const key of keys) transformField(out, key, encryptSecret);
  return out;
}
