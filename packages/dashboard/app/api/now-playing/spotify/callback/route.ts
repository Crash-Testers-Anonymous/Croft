import { decryptSecret, encryptSecret } from '@streamtool/shared';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/authz';
import { nowPlayingRow, saveNowPlayingRow } from '@/lib/now-playing-store';
import { resolveOrigin } from '@/lib/origin';

const ACCOUNTS_URL = process.env.SPOTIFY_ACCOUNTS_URL ?? 'https://accounts.spotify.com';

export async function GET(req: Request) {
  const origin = resolveOrigin(req);
  const fail = (message: string) =>
    NextResponse.redirect(`${origin}/now-playing?error=${encodeURIComponent(message)}`);
  await requireRole('editor');

  const url = new URL(req.url);
  const jar = await cookies();
  const expected = jar.get('spotify_connect_state')?.value;
  jar.delete('spotify_connect_state');
  const code = url.searchParams.get('code');
  if (!code || !expected || url.searchParams.get('state') !== expected) {
    return fail('Spotify sign-in did not complete. Try connecting again.');
  }

  const settings = (await nowPlayingRow())?.settings ?? {};
  const clientId = String(settings.spotifyClientId ?? '');
  const secret = String(settings.spotifyClientSecret ?? '');
  if (!clientId || !secret) return fail('Save your Spotify app first.');

  const res = await fetch(`${ACCOUNTS_URL}/api/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${decryptSecret(secret)}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${origin}/api/now-playing/spotify/callback`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = res.ok ? ((await res.json()) as { refresh_token?: string }) : {};
  if (!body.refresh_token) return fail(`Spotify refused the sign-in (${res.status}).`);
  await saveNowPlayingRow({ spotifyRefreshToken: encryptSecret(body.refresh_token) });
  return NextResponse.redirect(`${origin}/now-playing`);
}
