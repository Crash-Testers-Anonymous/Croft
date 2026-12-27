'use server';

import { revalidatePath } from 'next/cache';
import { requireExactRoles } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';

/** Running the stream's clocks is mod work, like the game queue. */
const MODS = ['owner', 'editor', 'mod'] as const;

export async function subathonControl(command: string, formData: FormData) {
  await requireExactRoles([...MODS]);
  await overlaysApi.post('/overlays/subathon/control', {
    command,
    duration: String(formData.get('duration') ?? '').trim(),
  });
  revalidatePath('/subathon');
}

export async function resetGoalAction(kind: string) {
  await requireExactRoles([...MODS]);
  await overlaysApi.post('/overlays/goals/reset', { kind });
  revalidatePath('/goals');
}
