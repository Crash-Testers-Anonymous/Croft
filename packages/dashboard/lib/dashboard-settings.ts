/**
 * Read-only accessor for the shared 'dashboard-settings' config row (see settings-actions.ts's
 * upsertConfig for the write side) — split out so non-'use server' modules like
 * auth/platform-oauth-login.ts can read a setting without importing a 'use server' file (Next.js
 * only allows importing async functions from a 'use server' module, not arbitrary constants/
 * types, and pulling in revalidatePath/etc there for a plain read would be the wrong layering).
 */
import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';

const ROW_NAME = 'dashboard-settings';

export async function getDashboardSettings(): Promise<Record<string, unknown>> {
  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, ROW_NAME));
  return row?.config ?? {};
}
