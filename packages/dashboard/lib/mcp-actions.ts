'use server';

import { randomBytes } from 'node:crypto';
import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import type { FormResult } from '@/components/ResultForm';
import { requireExactRoles } from '@/lib/authz';
import { db } from '@/lib/db';
import { hashToken, MCP_ROW } from '@/lib/mcp-access';

/** Replaces the old token, which stops working. */
export async function newMcpToken(form: FormData): Promise<FormResult> {
  await requireExactRoles(['owner']);
  const token = `croft_${randomBytes(32).toString('base64url')}`;
  const readOnly = form.get('changes') !== 'on';
  const config = { tokenHash: hashToken(token), readOnly };
  await db()
    .insert(schema.integrations)
    .values({ name: MCP_ROW, enabled: true, config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { config, updatedAt: new Date() },
    });
  revalidatePath('/ai-access');
  return {
    ok: true,
    message: `Copy it now, it is not shown again. It can ${readOnly ? 'only read' : 'read and change things'}.`,
    secret: token,
  };
}

export async function removeMcpToken(): Promise<FormResult> {
  await requireExactRoles(['owner']);
  await db().delete(schema.integrations).where(eq(schema.integrations.name, MCP_ROW));
  revalidatePath('/ai-access');
  return { ok: true, message: 'Removed. No assistant has access any more.' };
}
