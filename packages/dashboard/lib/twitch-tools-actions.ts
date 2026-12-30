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

const PANIC = '/panic';

export async function startPanicAction() {
  await requireExactRoles([...MODS]);
  await run(PANIC, () => core.post('/panic'));
}

export async function undoPanicAction(force: boolean) {
  await requireExactRoles([...MODS]);
  await run(PANIC, () => core.post('/panic/undo', { force }));
}

export async function removeSelectedAction(action: 'timeout' | 'ban', formData: FormData) {
  await requireExactRoles([...MODS]);
  const ids = formData.getAll('account').map(Number);
  await run(PANIC, () => core.post('/panic/remove', { ids, action }));
}

export async function liftRemovalsAction() {
  await requireExactRoles([...MODS]);
  await run(PANIC, () => core.post('/panic/lift'));
}

export async function savePanicSettingsAction(formData: FormData) {
  await requireRole('editor');
  const number = (key: string) => Number(formData.get(key));
  const optional = (key: string) => (formData.get(key) ? number(key) : null);
  const on = (key: string) => formData.get(key) === 'on';
  await run(PANIC, () =>
    core.put('/twitch-tools/settings/panic', {
      autoFollows: on('autoFollows'),
      followThreshold: number('followThreshold'),
      followWindowSeconds: number('followWindowSeconds'),
      autoMessages: on('autoMessages'),
      messageThreshold: number('messageThreshold'),
      messageWindowSeconds: number('messageWindowSeconds'),
      messageMinLength: number('messageMinLength'),
      lookbackSeconds: number('lookbackSeconds'),
      raidGraceSeconds: number('raidGraceSeconds'),
      followerOnlyMinutes: optional('followerOnlyMinutes'),
      slowSeconds: optional('slowSeconds'),
      emoteOnly: on('emoteOnly'),
      subscriberOnly: on('subscriberOnly'),
      chatMessage: String(formData.get('chatMessage') ?? ''),
    }),
  );
}

const VIPS = '/temp-vip';

export async function removeVipAction(id: number) {
  await requireExactRoles([...MODS]);
  await run(VIPS, () => core.post(`/temp-vips/${Number(id)}/remove`));
}

export async function extendVipAction(id: number, formData: FormData) {
  await requireExactRoles([...MODS]);
  await run(VIPS, () =>
    core.post(`/temp-vips/${Number(id)}/extend`, { minutes: Number(formData.get('minutes')) }),
  );
}

export async function saveVipSettingsAction(formData: FormData) {
  await requireRole('editor');
  await run(VIPS, () =>
    core.put('/twitch-tools/settings/vip', {
      enabled: formData.get('enabled') === 'on',
      stacking: formData.get('stacking') === 'on',
      slots: Number(formData.get('slots')),
      defaultMinutes: Number(formData.get('defaultMinutes')),
      maxMinutes: Number(formData.get('maxMinutes')),
      rewardTitle: String(formData.get('rewardTitle') ?? ''),
    }),
  );
}

const REWARDS = '/rewards';

export async function createChannelRewardAction(formData: FormData) {
  await requireRole('editor');
  await run(REWARDS, () =>
    core.post('/channel-rewards', {
      title: String(formData.get('title') ?? ''),
      cost: Number(formData.get('cost')),
      prompt: String(formData.get('prompt') ?? '').trim() || undefined,
      cooldownSeconds: Number(formData.get('cooldownSeconds')),
      autoFulfill: formData.get('autoFulfill') !== null,
    }),
  );
}

export async function deleteChannelRewardAction(id: number) {
  await requireRole('editor');
  await run(REWARDS, () => core.del(`/channel-rewards/${id}`));
}

/** No redirect: the switch itself goes back when this fails. */
export async function toggleChannelRewardAction(id: number, enabled: boolean) {
  await requireRole('editor');
  await core.put(`/channel-rewards/${id}`, { enabled });
  revalidatePath(REWARDS);
}
