'use server';

import { revalidatePath } from 'next/cache';
import { core } from '@/lib/core';

const PATH = '/counters';

export async function createCounter(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  if (!name) throw new Error('Name is required');
  const resetOnGameChange = formData.get('resetOnGameChange') === 'on';
  await core.post('/counters', { name, resetOnGameChange });
  revalidatePath(PATH);
}

export async function deleteCounter(id: number) {
  await core.del(`/counters/${id}`);
  revalidatePath(PATH);
}

export async function adjustCounter(id: number, delta: number) {
  await core.post(`/counters/${id}/adjust`, { delta });
  revalidatePath(PATH);
}

export async function resetCounter(id: number) {
  await core.post(`/counters/${id}/reset`);
  revalidatePath(PATH);
}
