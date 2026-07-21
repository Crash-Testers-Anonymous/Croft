'use server';

import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { core } from '@/lib/core';

/** Saves which event types show in the Overview page's "Recent activity" feed — checked
 * checkboxes are the visible set, stored as-is (including an empty array, meaning the streamer
 * unchecked everything). Unset (never saved) means "show everything", not "show nothing" — see
 * page.tsx's getOverviewData for how a null value is distinguished from an empty array. */
export async function updateHomeFeedFilter(formData: FormData) {
  await requireRole('editor');
  const visibleTypes = formData.getAll('visibleTypes').map(String);
  await core.put('/variables/global/home_feed_visible_types', { value: visibleTypes });
  revalidatePath('/');
}

/** Hides everything logged before now from the "Recent activity" feed — the underlying `events`
 * rows are untouched, this just moves the feed's cutoff forward. See page.tsx's getOverviewData
 * for how the cutoff is applied and unclearHomeFeed below for undoing it. */
export async function clearHomeFeed() {
  await requireRole('editor');
  await core.put('/variables/global/home_feed_cleared_at', { value: new Date().toISOString() });
  revalidatePath('/');
}

export async function unclearHomeFeed() {
  await requireRole('editor');
  await core.put('/variables/global/home_feed_cleared_at', { value: null });
  revalidatePath('/');
}
