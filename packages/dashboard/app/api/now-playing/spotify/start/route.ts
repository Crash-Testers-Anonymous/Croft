import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/authz';
import { nowPlayingRow } from '@/lib/now-playing-store';
import { resolveOrigin } from '@/lib/origin';

const ACCOUNTS_URL = process.env.SPOTIFY_ACCOUNTS_URL ?? 'https://accounts.spotify.com';

export async function GET(req: Request) {
  const origin = resolveOrigin(req);
  await requireRole('editor');
  const clientId = String((await nowPlayingRow())?.settings.spotifyClientId ?? '');
  if (!clientId) {
    return NextResponse.redirect(
      `${origin}/now-playing?error=${encodeURIComponent('Save your Spotify app first.')}`,
    );
  }
  const state = randomUUID();
  (await cookies()).set('spotify_connect_state', state, {
    httpOnly: true,
    maxAge: 300,
    path: '/',
  });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${origin}/api/now-playing/spotify/callback`,
    response_type: 'code',
    scope: 'user-read-currently-playing',
    state,
  });
  return NextResponse.redirect(`${ACCOUNTS_URL}/authorize?${params}`);
}
