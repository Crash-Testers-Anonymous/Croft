'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';

const PATH = '/rewards';

export async function createRewardItem(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const name = String(formData.get('name') ?? '').trim();
  const cost = Number(formData.get('cost') ?? 0);
  const description = String(formData.get('description') ?? '').trim() || null;
  const fulfillmentType = String(formData.get('fulfillmentType') ?? 'manual');
  const linkedActionIdRaw = formData.get('linkedActionId');
  const linkedActionId = linkedActionIdRaw ? Number(linkedActionIdRaw) : null;
  if (!name || cost <= 0) throw new Error('Name and a positive cost are required');

  await db().insert(schema.redemptionStoreItems).values({
    name,
    cost,
    description,
    fulfillmentType,
    linkedActionId,
    enabled: true,
  });
  revalidatePath(PATH);
}

export async function deleteRewardItem(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().delete(schema.redemptionStoreItems).where(eq(schema.redemptionStoreItems.id, id));
  revalidatePath(PATH);
}

export async function markRedemption(id: number, status: 'fulfilled' | 'rejected') {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().update(schema.redemptionLog).set({ status }).where(eq(schema.redemptionLog.id, id));
  revalidatePath(PATH);
}
