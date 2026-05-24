'use server';

import { revalidatePath } from 'next/cache';
import { overlaysApi } from '@/lib/overlays';

export async function testFireOverlay(name: string) {
  return overlaysApi.post<{ ok: boolean; delivered: number }>(`/overlays/${name}/test`, {});
}

export async function saveTipCupConfig(formData: FormData) {
  await overlaysApi.post('/overlays/tip-cup/config', {
    resetPeriod: String(formData.get('resetPeriod') ?? 'session'),
    timezone: String(formData.get('timezone') ?? 'UTC'),
    goalUnits: Number(formData.get('goalUnits') ?? 100),
    unitLabel: String(formData.get('unitLabel') ?? '$'),
    conversionRates: JSON.parse(String(formData.get('conversionRates') || '{}')),
  });
  revalidatePath('/overlays');
}

export async function resetTipCup() {
  await overlaysApi.post('/overlays/tip-cup/reset', {});
  revalidatePath('/overlays');
}
