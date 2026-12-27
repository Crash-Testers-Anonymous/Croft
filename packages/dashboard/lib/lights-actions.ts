'use server';

import { schema } from '@streamtool/db';
import { parseColour } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { db } from '@/lib/db';
import { integrationsFetch } from '@/lib/integrations-api';
import { lightsConfigFromForm } from '@/lib/lights-settings';

export async function saveLights(formData: FormData) {
  await requireRole('editor');
  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, 'homeassistant'));
  const config = lightsConfigFromForm(formData, row?.config ?? {});
  const enabled = formData.get('enabled') === 'on';
  await db()
    .insert(schema.integrations)
    .values({ name: 'homeassistant', enabled, config })
    .onConflictDoUpdate({
      target: schema.integrations.name,
      set: { enabled, config, updatedAt: new Date() },
    });
  revalidatePath('/lights');
}

export async function testLights(formData: FormData) {
  await requireRole('editor');
  const res = await integrationsFetch('/integrations/homeassistant/test', {
    colour: parseColour(formData.get('colour')),
  });
  if (!res.ok) throw new Error('The lights did not respond. Check the address, token and choice.');
}
