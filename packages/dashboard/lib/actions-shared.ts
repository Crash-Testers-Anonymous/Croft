'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles, requireRole } from '@/lib/authz';
import { db } from '@/lib/db';

export async function toggleIntegration(id: number, on: boolean) {
  await requireRole('editor');
  await db().update(schema.integrations).set({ enabled: on }).where(eq(schema.integrations.id, id));
  revalidatePath('/integrations');
  revalidatePath('/');
}

export async function togglePersona(id: number, on: boolean) {
  await requireRole('editor');
  await db().update(schema.personas).set({ enabled: on }).where(eq(schema.personas.id, id));
  revalidatePath('/personas');
  revalidatePath('/');
}

export async function toggleRewardItem(id: number, on: boolean) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db()
    .update(schema.redemptionStoreItems)
    .set({ enabled: on })
    .where(eq(schema.redemptionStoreItems.id, id));
  revalidatePath('/rewards');
}
