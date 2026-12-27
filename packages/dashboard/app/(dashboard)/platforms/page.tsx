import { schema } from '@streamtool/db';
import { missingTwitchFeatures } from '@streamtool/shared';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { db } from '@/lib/db';
import { resolveOriginFromRequestHeaders } from '@/lib/origin';
import {
  disconnectAccount,
  saveOAuthApp,
  saveTikTokAccount,
  setAccountEnabled,
} from '@/lib/platforms/actions';
import { fetchTikTokLiveStatus } from '@/lib/tiktok-status';

async function getAccounts() {
  const rows = await db().select().from(schema.platformAccounts);
  const byKey = new Map(rows.map((r) => [`${r.platform}:${r.role}`, r]));
  return byKey;
}

export default async function PlatformsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  let accounts: Map<string, typeof schema.platformAccounts.$inferSelect> | null = null;
  let dbError: string | null = null;
  try {
    accounts = await getAccounts();
  } catch (err) {
    dbError = err instanceof Error ? err.message : 'Database unreachable';
  }

  const twitchStreamer = accounts?.get('twitch:streamer');
  const twitchBot = accounts?.get('twitch:bot');
  const youtubeStreamer = accounts?.get('youtube:streamer');
  const youtubeBot = accounts?.get('youtube:bot');
  const kickStreamer = accounts?.get('kick:streamer');
  const kickBot = accounts?.get('kick:bot');
  const tiktok = accounts?.get('tiktok:streamer');
  const tiktokLive = tiktok?.username ? await fetchTikTokLiveStatus() : null;

  const origin = await resolveOriginFromRequestHeaders();
  const hasBot = Boolean(twitchBot?.connectedAt && twitchBot.enabled);
  const reconnect = [
    { label: 'Reconnect Twitch', account: twitchStreamer, role: 'streamer' as const },
    { label: 'Reconnect the Twitch bot account', account: twitchBot, role: 'bot' as const },
  ]
    .filter((r) => r.account?.connectedAt && r.account.enabled)
    .map((r) => ({
      ...r,
      features: missingTwitchFeatures(r.account?.grantedScopes, r.role, hasBot),
    }))
    .filter((r) => r.features.length > 0);

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / connections</div>
          <h1>Platforms</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Connect the accounts your bot runs as. Twitch and YouTube each need your own OAuth app —
          streamtool never ships a shared client. Both support a separate bot account so chat
          messages and mod actions don&apos;t come from your main channel login.
        </p>

        {error ? (
          <div className="callout danger">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
            <div>{error}</div>
          </div>
        ) : null}
        {dbError ? (
          <div className="callout danger">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
            <div>
              <b>Database unreachable.</b> {dbError}
            </div>
          </div>
        ) : null}

        {/* ---------- Twitch ---------- */}
        <div className="section">
          <div className="section-head">
            <h2>Twitch</h2>
          </div>
          {reconnect.map((r) => (
            <div key={r.role} className="callout" style={{ marginBottom: 14 }}>
              <div>
                <b>
                  {r.label} to turn on: {r.features.join(', ')}.
                </b>{' '}
                Chat and alerts keep working as they are.{' '}
                <a className="link-btn" href={`/api/platforms/twitch/connect/start?role=${r.role}`}>
                  Reconnect →
                </a>
              </div>
            </div>
          ))}
          <div className="grid" style={{ marginBottom: 16 }}>
            <AccountCard
              title="Streamer"
              connected={Boolean(twitchStreamer?.connectedAt)}
              username={twitchStreamer?.username}
              connectHref="/api/platforms/twitch/connect/start?role=streamer"
              onDisconnect={disconnectAccount.bind(null, 'twitch', 'streamer')}
              disabledReason={
                !twitchStreamer?.oauthClientId ? 'Save your Twitch app below first' : undefined
              }
              id={twitchStreamer?.id}
              enabled={twitchStreamer?.enabled}
            />
            <AccountCard
              title="Bot account"
              connected={Boolean(twitchBot?.connectedAt)}
              username={twitchBot?.username}
              connectHref="/api/platforms/twitch/connect/start?role=bot"
              onDisconnect={disconnectAccount.bind(null, 'twitch', 'bot')}
              disabledReason={
                !twitchStreamer?.oauthClientId ? 'Save your Twitch app below first' : undefined
              }
              hint="Log in as the bot's own Twitch account when prompted"
              id={twitchBot?.id}
              enabled={twitchBot?.enabled}
            />
          </div>
          <div className="form-card">
            <div className="callout">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
              </svg>
              <div>
                <b>Bring your own app.</b> Register one at{' '}
                <a
                  href="https://dev.twitch.tv/console/apps/create"
                  target="_blank"
                  rel="noreferrer"
                >
                  dev.twitch.tv/console
                </a>
                , add both redirect URIs below, then paste the client ID/secret. One app authorizes
                both the streamer and bot accounts above.
              </div>
            </div>
            <div className="field">
              <label htmlFor="f1_Redirect">Redirect URI (connect accounts)</label>
              <input
                id="f1_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/platforms/twitch/connect/callback`}
              />
            </div>
            <div className="field">
              <label htmlFor="f1b_Redirect">
                Redirect URI (Login page&apos;s &quot;Twitch&quot; button)
              </label>
              <input
                id="f1b_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/auth/twitch/callback`}
              />
              <div className="hint">
                A separate registered URI — Twitch rejects an OAuth request whose redirect_uri
                wasn&apos;t explicitly registered, even if the app itself is the same one.
              </div>
            </div>
            <ActionForm action={saveOAuthApp.bind(null, 'twitch', 'streamer')}>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="twitchClientId">Client ID</label>
                  <input
                    id="twitchClientId"
                    name="clientId"
                    required
                    defaultValue=""
                    placeholder="hf82n..."
                  />
                </div>
                <div className="field">
                  <label htmlFor="twitchClientSecret">Client secret</label>
                  <input
                    id="twitchClientSecret"
                    name="clientSecret"
                    type="password"
                    required
                    placeholder="••••••••"
                  />
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save Twitch app
              </button>
            </ActionForm>
          </div>
        </div>

        {/* ---------- YouTube ---------- */}
        <div className="section">
          <div className="section-head">
            <h2>YouTube</h2>
          </div>
          <div className="grid" style={{ marginBottom: 16 }}>
            <AccountCard
              title="Streamer"
              connected={Boolean(youtubeStreamer?.connectedAt)}
              username={youtubeStreamer?.username}
              connectHref="/api/platforms/youtube/connect/start?role=streamer"
              onDisconnect={disconnectAccount.bind(null, 'youtube', 'streamer')}
              disabledReason={
                !youtubeStreamer?.oauthClientId
                  ? 'Save the streamer OAuth client below first'
                  : undefined
              }
              id={youtubeStreamer?.id}
              enabled={youtubeStreamer?.enabled}
            />
            <AccountCard
              title="Bot account"
              connected={Boolean(youtubeBot?.connectedAt)}
              username={youtubeBot?.username}
              connectHref="/api/platforms/youtube/connect/start?role=bot"
              onDisconnect={disconnectAccount.bind(null, 'youtube', 'bot')}
              disabledReason={
                !youtubeBot?.oauthClientId ? 'Save the bot OAuth client below first' : undefined
              }
              hint="Can use its own Google Cloud project, or the same one as the streamer"
              id={youtubeBot?.id}
              enabled={youtubeBot?.enabled}
            />
          </div>
          <div className="form-card" style={{ marginBottom: 14 }}>
            <div className="callout">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
              </svg>
              <div>
                <b>Bring your own app.</b> First{' '}
                <a
                  href="https://console.cloud.google.com/apis/library/youtube.googleapis.com"
                  target="_blank"
                  rel="noreferrer"
                >
                  enable the YouTube Data API v3
                </a>{' '}
                on your Google Cloud project, then{' '}
                <a
                  href="https://console.cloud.google.com/apis/credentials"
                  target="_blank"
                  rel="noreferrer"
                >
                  create an OAuth client ID
                </a>{' '}
                (type: Web application), add both redirect URIs below, then paste its credentials.
                Streamer and bot each get their own form since YouTube allows separate projects.
              </div>
            </div>
            <div className="field">
              <label htmlFor="f2_Redirect">Redirect URI (connect accounts)</label>
              <input
                id="f2_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/platforms/youtube/connect/callback`}
              />
            </div>
            <div className="field">
              <label htmlFor="f2b_Redirect">
                Redirect URI (Login page&apos;s &quot;YouTube&quot; button)
              </label>
              <input
                id="f2b_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/auth/youtube/callback`}
              />
              <div className="hint">
                A separate registered URI on the SAME OAuth client — Google rejects a redirect_uri
                that wasn&apos;t explicitly registered.
              </div>
            </div>
          </div>
          <div className="grid">
            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Streamer OAuth client
              </div>
              <ActionForm action={saveOAuthApp.bind(null, 'youtube', 'streamer')}>
                <div className="field">
                  <label htmlFor="f3_Client">Client ID</label>
                  <input
                    id="f3_Client"
                    name="clientId"
                    required
                    placeholder="xxxx.apps.googleusercontent.com"
                  />
                </div>
                <div className="field">
                  <label htmlFor="f4_Client">Client secret</label>
                  <input id="f4_Client" name="clientSecret" type="password" required />
                </div>
                <button type="submit" className="btn primary">
                  Save
                </button>
              </ActionForm>
            </div>
            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Bot OAuth client
              </div>
              <ActionForm action={saveOAuthApp.bind(null, 'youtube', 'bot')}>
                <div className="field">
                  <label htmlFor="f5_Bot">Bot channel name</label>
                  <input id="f5_Bot" name="botUsername" placeholder="streamtool_bot" />
                </div>
                <div className="field">
                  <label htmlFor="f6_Client">Client ID</label>
                  <input
                    id="f6_Client"
                    name="clientId"
                    required
                    placeholder="xxxx.apps.googleusercontent.com"
                  />
                </div>
                <div className="field">
                  <label htmlFor="f7_Client">Client secret</label>
                  <input id="f7_Client" name="clientSecret" type="password" required />
                </div>
                <button type="submit" className="btn primary">
                  Save
                </button>
              </ActionForm>
            </div>
          </div>
        </div>

        {/* ---------- Kick ---------- */}
        <div className="section">
          <div className="section-head">
            <h2>Kick</h2>
          </div>
          <div className="grid" style={{ marginBottom: 16 }}>
            <AccountCard
              title="Streamer"
              connected={Boolean(kickStreamer?.connectedAt)}
              username={kickStreamer?.username}
              connectHref="/api/platforms/kick/connect/start?role=streamer"
              onDisconnect={disconnectAccount.bind(null, 'kick', 'streamer')}
              disabledReason={
                !kickStreamer?.oauthClientId ? 'Save your Kick app below first' : undefined
              }
              id={kickStreamer?.id}
              enabled={kickStreamer?.enabled}
            />
            <AccountCard
              title="Bot account"
              connected={Boolean(kickBot?.connectedAt)}
              username={kickBot?.username}
              connectHref="/api/platforms/kick/connect/start?role=bot"
              onDisconnect={disconnectAccount.bind(null, 'kick', 'bot')}
              disabledReason={
                !kickBot?.oauthClientId ? 'Save the bot OAuth app below first' : undefined
              }
              hint="Can use its own Kick Developer app, or the same one as the streamer"
              id={kickBot?.id}
              enabled={kickBot?.enabled}
            />
          </div>
          <div className="form-card" style={{ marginBottom: 14 }}>
            <div className="callout">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
              </svg>
              <div>
                <b>Bring your own app.</b> Register one in{' '}
                <a href="https://kick.com/settings/developer" target="_blank" rel="noreferrer">
                  Kick&apos;s developer settings
                </a>
                , add the redirect URI below, then paste its client ID/secret. Streamer and bot each
                get their own form, matching YouTube&apos;s per-role app model. Kick support is
                newer than Twitch/YouTube and hasn&apos;t been verified against a live account —
                expect to iterate on scopes/endpoints if something doesn&apos;t connect cleanly.
              </div>
            </div>
            <div className="field">
              <label htmlFor="f8_Redirect">Redirect URI</label>
              <input
                id="f8_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/platforms/kick/connect/callback`}
              />
            </div>
          </div>
          <div className="grid">
            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Streamer OAuth app
              </div>
              <ActionForm action={saveOAuthApp.bind(null, 'kick', 'streamer')}>
                <div className="field">
                  <label htmlFor="f9_Client">Client ID</label>
                  <input id="f9_Client" name="clientId" required placeholder="01hz..." />
                </div>
                <div className="field">
                  <label htmlFor="f10_Client">Client secret</label>
                  <input id="f10_Client" name="clientSecret" type="password" required />
                </div>
                <button type="submit" className="btn primary">
                  Save
                </button>
              </ActionForm>
            </div>
            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Bot OAuth app
              </div>
              <ActionForm action={saveOAuthApp.bind(null, 'kick', 'bot')}>
                <div className="field">
                  <label htmlFor="f11_Client">Client ID</label>
                  <input id="f11_Client" name="clientId" required placeholder="01hz..." />
                </div>
                <div className="field">
                  <label htmlFor="f12_Client">Client secret</label>
                  <input id="f12_Client" name="clientSecret" type="password" required />
                </div>
                <button type="submit" className="btn primary">
                  Save
                </button>
              </ActionForm>
            </div>
          </div>
        </div>

        {/* ---------- TikTok ---------- */}
        <div className="section">
          <div className="section-head">
            <h2>
              TikTok{' '}
              <span className="meta" style={{ fontWeight: 400 }}>
                — no OAuth, TikTok LIVE has no public API
              </span>
            </h2>
          </div>
          <div className="grid" style={{ marginBottom: 16 }}>
            <AccountCard
              title="Streamer"
              connected={Boolean(tiktok?.username)}
              username={tiktok?.username}
              live={tiktokLive?.live}
              hint="Reads the public LIVE room for this username"
              id={tiktok?.id}
              enabled={tiktok?.enabled}
            />
          </div>
          <div className="form-card">
            <ActionForm action={saveTikTokAccount}>
              <div className="field">
                <label htmlFor="ttUsername">TikTok username</label>
                <input
                  id="ttUsername"
                  name="username"
                  required
                  defaultValue={tiktok?.username ?? ''}
                  placeholder="zoe_streams"
                />
              </div>
              <div className="field">
                <label htmlFor="ttSession">Session ID (optional)</label>
                <input
                  id="ttSession"
                  name="sessionId"
                  type="password"
                  placeholder="only needed for age-restricted/private rooms"
                />
                <div className="hint">
                  The ttwid/sessionid cookie value from a logged-in browser session — stored
                  encrypted.
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </ActionForm>
          </div>
        </div>
      </div>
    </>
  );
}

function AccountCard({
  title,
  connected,
  username,
  connectHref,
  onDisconnect,
  disabledReason,
  hint,
  live,
  id,
  enabled,
}: {
  title: string;
  connected: boolean;
  username?: string | null;
  connectHref?: string;
  onDisconnect?: () => Promise<void>;
  disabledReason?: string;
  hint?: string;
  /** Distinct from `connected` ("account/username configured") — whether the platform is
   * actually live right now. Omit entirely for platforms with no such signal (Twitch/YouTube
   * show OAuth connection state instead). `undefined` while unknown (e.g. the tiktok service
   * couldn't be reached) renders neither the live nor the offline pill. */
  live?: boolean;
  /** platform_accounts row id — needed to target the enable/disable toggle. Omitted (no toggle
   * rendered) for a not-yet-connected account, which has no row to toggle. */
  id?: number;
  /** Whether a connected account is currently being acted on — pausing it (via the toggle) stops
   * chat/EventSub/commands from using it without disconnecting (no re-auth needed to resume). */
  enabled?: boolean;
}) {
  return (
    <div className={`card ${connected ? '' : 'off'}`}>
      <div className="card-top">
        <div className="card-id">
          <div>
            <div className="card-name">{title}</div>
            <div className="card-kind">{username ? `@${username}` : 'not connected'}</div>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' }}>
          <span className={`pill ${connected ? 'live' : 'off'}`}>
            {connected ? <span className="dot live" /> : null}
            {connected ? 'connected' : 'not connected'}
          </span>
          {connected && live !== undefined ? (
            <span className={`pill ${live ? 'live' : 'off'}`}>
              {live ? <span className="dot live" /> : null}
              {live ? 'LIVE now' : 'offline'}
            </span>
          ) : null}
        </div>
      </div>
      {hint ? <div className="card-desc">{hint}</div> : null}
      {connected && id !== undefined ? (
        <div className="card-meta">
          <Toggle
            id={id}
            defaultOn={enabled ?? true}
            action={setAccountEnabled}
            label={`${(enabled ?? true) ? 'Pause' : 'Resume'} ${title}`}
          />
          <span>
            {(enabled ?? true) ? 'Active — being acted on' : 'Paused — not being acted on'}
          </span>
        </div>
      ) : null}
      <div className="card-actions">
        {connectHref ? (
          disabledReason ? (
            <span className="link-btn" style={{ color: 'var(--text-faint)', cursor: 'default' }}>
              {disabledReason}
            </span>
          ) : (
            <a className="link-btn" style={{ color: 'var(--accent)' }} href={connectHref}>
              {connected ? 'Re-authorize' : 'Authorize'} →
            </a>
          )
        ) : null}
        {connected && onDisconnect ? (
          <ActionForm action={onDisconnect}>
            <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
              Disconnect
            </button>
          </ActionForm>
        ) : null}
      </div>
    </div>
  );
}
