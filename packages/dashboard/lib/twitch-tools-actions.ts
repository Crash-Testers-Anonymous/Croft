'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireExactRoles, requireRole } from '@/lib/authz';
import { CoreApiError, core } from '@/lib/core';

/** Next.js hides a thrown message in production, so a refusal is shown through the URL instead. */
async function run(page: string, call: () => Promise<unknown>): Promise<void> {
  let problem: string | null = null;
  try {
    await call();
  } catch (err) {
    if (!(err instanceof CoreApiError)) throw err;
    try {
      problem = String((JSON.parse(err.message) as { error?: unknown }).error ?? err.message);
    } catch {
      problem = err.message;
    }
  }
  revalidatePath(page);
  redirect(problem ? `${page}?error=${encodeURIComponent(problem.slice(0, 300))}` : page);
}

const MODS = ['owner', 'editor', 'mod'] as const;
const RAID = '/raid-out';

export async function startRaidAction(login: string) {
  await requireExactRoles([...MODS]);
  await run(RAID, () => core.post('/raid-out/raid', { login }));
}

export async function startRaidVoteAction(formData: FormData) {
  await requireExactRoles([...MODS]);
  await run(RAID, () => core.post('/raid-out/vote', { logins: formData.getAll('login') }));
}

export async function cancelRaidAction() {
  await requireExactRoles([...MODS]);
  await run(RAID, () => core.post('/raid-out/cancel'));
}

export async function saveRaidSettingsAction(formData: FormData) {
  await requireRole('editor');
  await run(RAID, () =>
    core.put('/twitch-tools/settings/raid', {
      voteSeconds: Number(formData.get('voteSeconds')),
      voteChoices: Number(formData.get('voteChoices')),
      announceMessage: String(formData.get('announceMessage') ?? ''),
      raidMessage: String(formData.get('raidMessage') ?? ''),
    }),
  );
}

const ADS = '/ad-breaks';

export async function saveAdSettingsAction(formData: FormData) {
  await requireRole('editor');
  await run(ADS, () =>
    core.put('/twitch-tools/settings/ads', {
      enabled: formData.get('enabled') === 'on',
      warnSeconds: Number(formData.get('warnSeconds')),
      warnMessage: String(formData.get('warnMessage') ?? ''),
      startMessage: String(formData.get('startMessage') ?? ''),
      endMessage: String(formData.get('endMessage') ?? ''),
    }),
  );
}
