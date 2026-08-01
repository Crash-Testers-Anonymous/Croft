'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/automod';

export async function createAutomodRule(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const name = String(formData.get('name') ?? '').trim();
  const ruleType = String(formData.get('ruleType') ?? 'word');
  const action = String(formData.get('action') ?? 'warn');
  const timeoutSeconds = Number(formData.get('timeoutSeconds') ?? 600);
  const exemptAtLevel = String(formData.get('exemptAtLevel') ?? 'moderator');
  if (!name) throw new Error('Name is required');

  const patch: {
    name: string;
    ruleType: string;
    action: string;
    timeoutSeconds: number;
    exemptAtLevel: string;
    pattern?: string | null;
    threshold?: number | null;
  } = { name, ruleType, action, timeoutSeconds, exemptAtLevel };

  if (ruleType === 'word') {
    const pattern = String(formData.get('pattern') ?? '').trim();
    if (!pattern) throw new Error('A word/phrase pattern is required for a word rule');
    patch.pattern = pattern;
  } else {
    const threshold = Number(formData.get('threshold') ?? 0.5);
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
      throw new Error('Threshold must be a number between 0 and 1');
    }
    patch.threshold = threshold;
  }

  await db().insert(schema.automodRules).values(patch);
  revalidatePath(PATH);
}

export async function deleteAutomodRule(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().delete(schema.automodRules).where(eq(schema.automodRules.id, id));
  revalidatePath(PATH);
}

export async function toggleAutomodRule(id: number, enabled: boolean) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().update(schema.automodRules).set({ enabled }).where(eq(schema.automodRules.id, id));
  revalidatePath(PATH);
}
