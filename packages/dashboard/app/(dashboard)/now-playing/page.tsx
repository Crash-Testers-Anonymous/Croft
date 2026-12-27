import { decryptSecret } from '@streamtool/shared';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { getCurrentUserRole } from '@/lib/authz';
import { disconnectSpotify, newPlayerToken, saveNowPlaying } from '@/lib/now-playing-actions';
import { nowPlayingRow } from '@/lib/now-playing-store';
import { resolveOriginFromRequestHeaders } from '@/lib/origin';
import { overlayPublicUrl } from '@/lib/overlays';

export default async function NowPlayingPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  const { error } = await searchParams;
  const row = await nowPlayingRow();
  const s = (row?.settings ?? {}) as Record<string, string | undefined>;
  const token = s.apiToken ? decryptSecret(s.apiToken) : '';
  const origin = await resolveOriginFromRequestHeaders();
  const endpoint = overlayPublicUrl('/now-playing').split('?')[0];

  const field = (name: string, label: string, props?: { type?: string; placeholder?: string }) => (
    <div className="field">
      <label htmlFor={`np_${name}`}>{label}</label>
      <input
        id={`np_${name}`}
        name={name}
        type={props?.type ?? 'text'}
        autoComplete="off"
        placeholder={props?.placeholder}
        defaultValue={props?.type === 'password' ? '' : (s[name] ?? '')}
      />
    </div>
  );
  const saved = (name: string) => (s[name] ? 'saved — leave empty to keep' : '');

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Now Playing</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Shows the current song on <code>/overlays/now-playing</code> and answers{' '}
          <code>!song</code>. Use any of the sources below. The overlay hides itself when nothing
          plays.
        </p>
        {error ? (
          <div className="callout danger">
            <div>{error.slice(0, 200)}</div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Players that send to Croft</h2>
          </div>
          <div className="form-card">
            <div className="field">
              <label htmlFor="np_token">Player token</label>
              <input id="np_token" readOnly value={token} placeholder="none yet" />
              <div className="hint">
                Any script: <code>POST {endpoint}</code> with{' '}
                <code>Authorization: Bearer &lt;token&gt;</code> and{' '}
                <code>{'{"title": "...", "artist": "...", "cover": "https://..."}'}</code>. Send{' '}
                <code>{'{"playing": false}'}</code> when it stops.
              </div>
              <div className="hint">
                ListenBrainz-compatible players (Navidrome, multi-scrobbler): API address{' '}
                <code>{endpoint}/listenbrainz</code> with the same token.
              </div>
              <div className="hint">
                Tuna needs no token: enter its address in the Now Playing overlay&apos;s settings on
                the Overlays page.
              </div>
            </div>
            <ActionForm action={newPlayerToken}>
              <button type="submit" className="btn">
                {token ? 'Replace token' : 'Create token'}
              </button>
            </ActionForm>
          </div>
        </div>

        <ActionForm action={saveNowPlaying} className="form-card">
          <h2>Spotify (your own app)</h2>
          <div className="hint">
            Create an app at developer.spotify.com and add the redirect URI{' '}
            <code>{origin}/api/now-playing/spotify/callback</code>.
          </div>
          <div className="field-row">
            {field('spotifyClientId', 'Client ID')}
            {field('spotifyClientSecret', 'Client secret', {
              type: 'password',
              placeholder: saved('spotifyClientSecret'),
            })}
          </div>

          <h2>Navidrome or another Subsonic server</h2>
          <div className="field-row">
            {field('navidromeUrl', 'Server address', { type: 'url' })}
            {field('navidromeUser', 'User name')}
            {field('navidromePassword', 'Password', {
              type: 'password',
              placeholder: saved('navidromePassword'),
            })}
          </div>

          <h2>ListenBrainz server</h2>
          <div className="field-row">
            {field('listenbrainzUrl', 'API address', { type: 'url' })}
            {field('listenbrainzUser', 'User name')}
          </div>
          <button type="submit" className="btn primary">
            Save
          </button>
        </ActionForm>

        {s.spotifyClientId && s.spotifyClientSecret ? (
          <div className="form-card">
            {row?.spotifyRefreshToken ? (
              <ActionForm action={disconnectSpotify}>
                <p>Spotify is connected.</p>
                <button type="submit" className="btn">
                  Disconnect Spotify
                </button>
              </ActionForm>
            ) : (
              <a className="btn primary" href="/api/now-playing/spotify/start">
                Connect Spotify
              </a>
            )}
          </div>
        ) : null}
      </div>
    </>
  );
}
