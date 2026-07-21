'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { createLocalUser } from '@/lib/auth/local';
import { ROLES, type Role, requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/users';
const SETTINGS_ROW_NAME = 'dashboard-settings';

async function getSettingsRow() {
  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, SETTINGS_ROW_NAME));
  return row;
}

async function upsertSettings(patch: Record<string, unknown>) {
  const row = await getSettingsRow();
  if (row) {
    await db()
      .update(schema.integrations)
      .set({ config: { ...row.config, ...patch }, updatedAt: new Date() })
      .where(eq(schema.integrations.id, row.id));
  } else {
    await db()
      .insert(schema.integrations)
      .values({ name: SETTINGS_ROW_NAME, enabled: true, config: patch });
  }
}

function assertValidRole(value: unknown): asserts value is Role {
  if (typeof value !== 'string' || !(ROLES as string[]).includes(value)) {
    throw new Error(`invalid role "${String(value)}"`);
  }
}

export async function createUser(formData: FormData) {
  await requireExactRoles(['owner']);
  const username = String(formData.get('username') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const role = String(formData.get('role') ?? 'viewer');
  assertValidRole(role);
  if (role === 'owner') {
    throw new Error(
      'Cannot create a second owner — promote an existing account to owner instead of creating a new one at that role.',
    );
  }
  if (!username || password.length < 8) {
    throw new Error('Username is required and password must be at least 8 characters.');
  }
  await createLocalUser(username, password, role);
  revalidatePath(PATH);
}

export async function updateUserRole(userId: number, role: string) {
  await requireExactRoles(['owner']);
  assertValidRole(role);

  const [target] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!target) throw new Error('User not found.');

  if (role === 'owner' && target.role !== 'owner') {
    throw new Error(
      'Cannot promote to owner directly — this installation allows exactly one owner, enforced at the database level.',
    );
  }
  if (target.role === 'owner' && role !== 'owner') {
    // Demoting the sole remaining owner would leave the install with zero owners — the partial
    // unique index (users_single_owner_idx) only prevents a SECOND owner, it doesn't stop the
    // only one from being demoted away. Since exactly one owner ever exists and requireExactRoles
    // above already confirmed the caller IS the owner, `target.role === 'owner'` here always
    // means "the caller is trying to demote themselves" — there's no other owner it could be.
    throw new Error('Cannot demote the only owner — promote another account to owner first.');
  }

  await db().update(schema.users).set({ role }).where(eq(schema.users.id, userId));
  revalidatePath(PATH);
}

export async function deleteUser(userId: number) {
  const { userId: callerId } = await requireExactRoles(['owner']);
  if (userId === callerId) throw new Error('Cannot delete your own account.');
  const [target] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (target?.role === 'owner') throw new Error('Cannot delete the owner account.');
  await db().delete(schema.users).where(eq(schema.users.id, userId));
  revalidatePath(PATH);
}

export async function saveLoginToggles(formData: FormData) {
  await requireExactRoles(['owner']);
  await upsertSettings({
    allowNewTwitchLogins: formData.get('allowNewTwitchLogins') === 'on',
    allowNewYoutubeLogins: formData.get('allowNewYoutubeLogins') === 'on',
  });
  revalidatePath(PATH);
}
