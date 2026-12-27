'use server';

import { findSeenViewers, saveViewerSettings, schema } from '@streamtool/db';
import { eq, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireExactRoles } from '@/lib/authz';
import { core } from '@/lib/core';
import { db } from '@/lib/db';
import { overlaysApi } from '@/lib/overlays';
import { VIEWER_FEATURES, type ViewerFeatureKey } from '@/lib/viewer-features';

const PATH = '/viewers';

const lines = (formData: FormData, key: string) => String(formData.get(key) ?? '').split(/[\n,]/);

export async function setViewerFeatureAction(key: ViewerFeatureKey, on: boolean) {
  await requireExactRoles(['owner', 'editor']);
  const feature = VIEWER_FEATURES.find((f) => f.key === key);
  if (!feature) throw new Error('Unknown feature.');
  const rows = await db()
    .select({ id: schema.actionSteps.actionId })
    .from(schema.actionSteps)
    .where(inArray(schema.actionSteps.stepType, [...feature.steps]));
  // Through core's API so its action cache is refreshed.
  for (const id of new Set(rows.map((r) => r.id))) {
    await core.post(`/actions/${id}`, { enabled: on });
  }
  revalidatePath(PATH);
}

export async function saveCheckinSettingsAction(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await saveViewerSettings(db(), {
    rewardTitle: String(formData.get('rewardTitle') ?? ''),
    milestones: lines(formData, 'milestones'),
  });
  revalidatePath(PATH);
}

export async function saveRankSettingsAction(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await saveViewerSettings(db(), {
    rankBasis: formData.get('rankBasis') === 'hours' ? 'hours' : 'points',
    ranks: lines(formData, 'ranks'),
  });
  revalidatePath(PATH);
}

export async function saveHiddenViewersAction(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await saveViewerSettings(db(), { hiddenUsers: lines(formData, 'hiddenUsers') });
  revalidatePath(PATH);
}

/** The asset's file name if it exists and is of this kind, '' for none. */
async function assetFile(value: FormDataEntryValue | null, kind: 'sound' | 'image') {
  const fileName = String(value ?? '');
  if (!fileName) return '';
  const [asset] = await db()
    .select({ kind: schema.overlayAssets.kind })
    .from(schema.overlayAssets)
    .where(eq(schema.overlayAssets.fileName, fileName));
  if (asset?.kind !== kind) throw new Error(`Pick an uploaded ${kind} file.`);
  return fileName;
}

export async function saveWalkonAction(formData: FormData) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const typed = String(formData.get('viewer') ?? '').slice(0, 300);
  const matches = await findSeenViewers(db(), typed);
  // Redirect, not throw: production builds strip the message off a thrown action error.
  if (matches.length !== 1) {
    const problem = matches.length === 0 ? 'none' : 'many';
    redirect(`${PATH}?walkon=${problem}&viewer=${encodeURIComponent(typed)}#walkons`);
  }
  const [{ platform, userId, displayName }] = matches;
  const values = {
    greeting: String(formData.get('greeting') ?? '')
      .trim()
      .slice(0, 200),
    soundFile: await assetFile(formData.get('soundFile'), 'sound'),
    imageFile: await assetFile(formData.get('imageFile'), 'image'),
    sayInChat: formData.get('sayInChat') === 'on',
  };
  await db()
    .insert(schema.viewerWalkons)
    .values({ platform, userId, displayName, ...values })
    .onConflictDoUpdate({
      target: [schema.viewerWalkons.platform, schema.viewerWalkons.userId],
      set: { displayName, ...values },
    });
  revalidatePath(PATH);
  redirect(`${PATH}#walkons`);
}

export async function deleteWalkonAction(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  await db().delete(schema.viewerWalkons).where(eq(schema.viewerWalkons.id, id));
  revalidatePath(PATH);
}

/** Plays a walk-on on the open overlay without using up this stream's turn. */
export async function testWalkonAction(id: number) {
  await requireExactRoles(['owner', 'editor', 'mod']);
  const [row] = await db()
    .select()
    .from(schema.viewerWalkons)
    .where(eq(schema.viewerWalkons.id, id));
  if (!row) return;
  const url = (file: string) => (file ? `/overlays/assets/files/${file}` : '');
  await overlaysApi.post('/overlays/walk-on/test', {
    type: 'walkon.show',
    data: {
      name: row.displayName,
      greeting: row.greeting,
      soundUrl: url(row.soundFile),
      imageUrl: url(row.imageFile),
    },
  });
}
