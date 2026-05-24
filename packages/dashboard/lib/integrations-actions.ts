'use server';

import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db';

const PATH = '/integrations';

export async function createIntegration(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  if (!name) return;
  await db().insert(schema.integrations).values({ name, enabled: false, config: {} });
  revalidatePath(PATH);
}

export async function saveIntegrationConfig(id: number, formData: FormData) {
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

export async function deleteIntegration(id: number) {
  await db().delete(schema.integrations).where(eq(schema.integrations.id, id));
  revalidatePath(PATH);
}

export async function toggleWsInstance(id: number, on: boolean) {
  await db()
    .update(schema.websocketClientInstances)
    .set({ enabled: on, updatedAt: new Date() })
    .where(eq(schema.websocketClientInstances.id, id));
  revalidatePath(PATH);
}

export async function createWsInstance(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  const url = String(formData.get('url') ?? '').trim();
  if (!name || !url) return;
  await db().insert(schema.websocketClientInstances).values({ name, url, enabled: true });
  revalidatePath(PATH);
}

export async function deleteWsInstance(id: number) {
  await db()
    .delete(schema.websocketClientInstances)
    .where(eq(schema.websocketClientInstances.id, id));
  revalidatePath(PATH);
}

export async function toggleHttpPollInstance(id: number, on: boolean) {
  await db()
    .update(schema.httpPollInstances)
    .set({ enabled: on, updatedAt: new Date() })
    .where(eq(schema.httpPollInstances.id, id));
  revalidatePath(PATH);
}

export async function createHttpPollInstance(formData: FormData) {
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
  await db().delete(schema.httpPollInstances).where(eq(schema.httpPollInstances.id, id));
  revalidatePath(PATH);
}
