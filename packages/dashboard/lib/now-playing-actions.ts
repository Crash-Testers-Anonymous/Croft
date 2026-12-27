'use server';

import { randomBytes } from 'node:crypto';
import { encryptSecret } from '@streamtool/shared';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/authz';
import { nowPlayingFromForm } from '@/lib/now-playing-settings';
import { nowPlayingRow, saveNowPlayingRow } from '@/lib/now-playing-store';

export async function saveNowPlaying(formData: FormData) {
  await requireRole('editor');
  const row = await nowPlayingRow();
  const settings = nowPlayingFromForm(formData, row?.settings ?? {});
  // A token from one Spotify app is no use to another.
  const sameApp = settings.spotifyClientId === (row?.settings.spotifyClientId ?? '');
  await saveNowPlayingRow({ settings, ...(sameApp ? {} : { spotifyRefreshToken: null }) });
  revalidatePath('/now-playing');
}

/** Returns the new token: the only time it is ever shown. */
export async function newPlayerToken(): Promise<string> {
  await requireRole('editor');
  const row = await nowPlayingRow();
  const token = randomBytes(24).toString('base64url');
  await saveNowPlayingRow({ settings: { ...row?.settings, apiToken: encryptSecret(token) } });
  revalidatePath('/now-playing');
  return token;
}

export async function disconnectSpotify() {
  await requireRole('editor');
  await saveNowPlayingRow({ spotifyRefreshToken: null });
  revalidatePath('/now-playing');
}
