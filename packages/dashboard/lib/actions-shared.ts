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

/** Toggles a scheduled (timer) trigger's own enabled flag — separate from the parent action's
 * enabled flag (toggleAction in actions-core.ts). This only pauses the schedule itself; the
 * scheduler (packages/core/src/scheduler.ts) already reads scheduledTriggers.enabled and skips
 * disabled rows, so no core changes are needed to make this toggle take effect. */
export async function toggleScheduledTrigger(id: number, on: boolean) {
  await requireRole('editor');
  await db()
    .update(schema.scheduledTriggers)
    .set({ enabled: on })
    .where(eq(schema.scheduledTriggers.id, id));
  revalidatePath('/timers');
}
