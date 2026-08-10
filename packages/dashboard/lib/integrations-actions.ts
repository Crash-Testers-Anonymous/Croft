'use server';

import { schema } from '@streamtool/db';
import { encryptSecret } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { db } from '@/lib/db';
import { schemaFor } from '@/lib/integrations-schema';

const PATH = '/integrations';

export async function createIntegration(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) return;
  await db().insert(schema.integrations).values({ name, enabled: false, config: {} });
  revalidatePath(PATH);
}

export async function saveIntegrationConfig(id: number, formData: FormData) {
  await requireRole('editor');
  const raw = String(formData.get('config') ?? '{}');
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(raw || '{}');
  } catch {
    throw new Error('Config must be valid JSON');
  }
  await db()
    .update(schema.integrations)
    .set({ config, updatedAt: new Date() })
    .where(eq(schema.integrations.id, id));
  revalidatePath(PATH);
}

/**
 * Create-or-update for one of the known integration-type cards on the Integrations page — a
 * single form covers both "add" (no row exists yet for this name) and "edit" (one already does),
 * since the enable checkbox and config fields live in the same card/form now.
 *
 * Secret fields (schema's `secret: true`/`secretArrayField`) are encrypted here via
 * @streamtool/shared's encryptSecret before the row is written — this used to be the actual bug:
 * the old raw-JSON-textarea flow (saveIntegrationConfig above, still used by any legacy/unknown
 * integration name) writes config straight through with NO encryption at all, even though
 * packages/integrations/src/registry.ts's read path unconditionally tries to *decrypt* every
 * module's declared secretFields — meaning any integration configured through the old dashboard
 * flow had its secret stored in plaintext AND was almost certainly failing to load at all
 * (decryptSecret throws on a plaintext value, registry.ts degrades that integration to disabled
 * rather than crash — silent, not obviously connected to "my Discord webhook secret is plaintext
 * in the database"). Fixed here; the fields this schema doesn't cover keep going through the
 * unencrypted textarea path, which only applies to a manually-inserted/legacy row with a name
 * outside INTEGRATION_TYPES — worth revisiting if that ever becomes a real path again.
 *
 * A blank secret field means "leave the existing encrypted value alone", not "clear it" — the
 * same convention already used for other things in this app that would otherwise be very easy to
 * wipe by accident (e.g. re-saving a card just to toggle it enabled/disabled). A non-blank value
 * always means "encrypt and store this as the new value".
 */
export async function saveIntegrationCard(name: string, formData: FormData) {
  await requireRole('editor');
  const typeSchema = schemaFor(name);
  if (!typeSchema) throw new Error(`Unknown integration type "${name}"`);

  const [existing] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, name))
    .limit(1);
  const existingConfig = (existing?.config ?? {}) as Record<string, unknown>;

  const enabled = formData.get('enabled') === 'on';
  const config: Record<string, unknown> = { ...existingConfig };

  for (const field of typeSchema.fields) {
    const raw = formData.get(field.key);
    const value = typeof raw === 'string' ? raw.trim() : '';

    if (field.type === 'json') {
      if (!value) {
        // Blank JSON field: leave whatever array was already saved untouched (same
        // don't-accidentally-wipe-it-on-an-unrelated-save principle as secret fields), rather
        // than replacing it with an empty array.
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new Error(`${field.label} must be valid JSON.`);
      }
      if (!Array.isArray(parsed)) throw new Error(`${field.label} must be a JSON array.`);
      config[field.key] = field.secretArrayField
        ? parsed.map((item) =>
            item && typeof item === 'object' && typeof item[field.secretArrayField!] === 'string'
              ? { ...item, [field.secretArrayField!]: encryptSecret(item[field.secretArrayField!]) }
              : item,
          )
        : parsed;
      continue;
    }

    if (field.type === 'checkbox') {
      // A checkbox always has a definite state (checked or not) — unlike text/secret fields,
      // there's no "blank means leave unchanged" case to preserve here.
      config[field.key] = formData.get(field.key) === 'on';
      continue;
    }

    if (field.secret) {
      if (value) config[field.key] = encryptSecret(value);
      // else: leave config[field.key] as whatever was already there (spread from
      // existingConfig above) — blank means "unchanged", not "clear".
      continue;
    }

    if (field.type === 'number') {
      if (value) config[field.key] = Number(value);
      continue;
    }

    if (value) config[field.key] = value;
    else delete config[field.key];
  }

  await db()
    .insert(schema.integrations)
    .values({ name, enabled, config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { enabled, config, updatedAt: new Date() },
    });
  revalidatePath(PATH);
}

export async function deleteIntegration(id: number) {
  await requireRole('editor');
  await db().delete(schema.integrations).where(eq(schema.integrations.id, id));
  revalidatePath(PATH);
}

export async function toggleWsInstance(id: number, on: boolean) {
  await requireRole('editor');
  await db()
    .update(schema.websocketClientInstances)
    .set({ enabled: on, updatedAt: new Date() })
    .where(eq(schema.websocketClientInstances.id, id));
  revalidatePath(PATH);
}

export async function createWsInstance(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  const url = String(formData.get('url') ?? '').trim();
  if (!name || !url) return;
  await db().insert(schema.websocketClientInstances).values({ name, url, enabled: true });
  revalidatePath(PATH);
}

export async function deleteWsInstance(id: number) {
  await requireRole('editor');
  await db()
    .delete(schema.websocketClientInstances)
    .where(eq(schema.websocketClientInstances.id, id));
  revalidatePath(PATH);
}

export async function toggleHttpPollInstance(id: number, on: boolean) {
  await requireRole('editor');
  await db()
    .update(schema.httpPollInstances)
    .set({ enabled: on, updatedAt: new Date() })
    .where(eq(schema.httpPollInstances.id, id));
  revalidatePath(PATH);
}

export async function createHttpPollInstance(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  const url = String(formData.get('url') ?? '').trim();
  const jsonPath = String(formData.get('jsonPath') ?? '').trim();
  const pollIntervalMs = Number(formData.get('pollIntervalMs') ?? 30000);
  if (!name || !url || !jsonPath) return;
  await db()
    .insert(schema.httpPollInstances)
    .values({ name, url, jsonPath, pollIntervalMs, enabled: true });
  revalidatePath(PATH);
}

export async function deleteHttpPollInstance(id: number) {
  await requireRole('editor');
  await db().delete(schema.httpPollInstances).where(eq(schema.httpPollInstances.id, id));
  revalidatePath(PATH);
}

export async function toggleDonorDriveInstance(id: number, on: boolean) {
  await requireRole('editor');
  await db()
    .update(schema.donorDriveInstances)
    .set({ enabled: on, updatedAt: new Date() })
    .where(eq(schema.donorDriveInstances.id, id));
  revalidatePath(PATH);
}

export async function createDonorDriveInstance(formData: FormData) {
  await requireRole('editor');
  const name = String(formData.get('name') ?? '').trim();
  const domain = String(formData.get('domain') ?? '').trim();
  const participantId = String(formData.get('participantId') ?? '').trim();
  const pollIntervalMs = Number(formData.get('pollIntervalMs') ?? 30000);
  if (!name || !domain || !participantId) return;
  await db()
    .insert(schema.donorDriveInstances)
    .values({ name, domain, participantId, pollIntervalMs, enabled: true });
  // The donordrive module itself (packages/integrations/src/integrations/donordrive.ts) is
  // gated by its own `integrations` row's `enabled` flag, same as every other integration — but
  // unlike the fixed-card integrations, there's no master on/off card for it anymore (per-drive
  // `enabled` in the table below is the only on/off control a streamer has now), so this is the
  // only place that ever sets that row. Always force it true on every add rather than
  // onConflictDoNothing: with no UI path left to flip it back on, leaving a stale `false` in
  // place would silently strand every drive already in the table.
  await db()
    .insert(schema.integrations)
    .values({ name: 'donordrive', enabled: true, config: {} })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { enabled: true, updatedAt: new Date() },
    });
  revalidatePath(PATH);
}

export async function deleteDonorDriveInstance(id: number) {
  await requireRole('editor');
  await db().delete(schema.donorDriveInstances).where(eq(schema.donorDriveInstances.id, id));
  revalidatePath(PATH);
}
