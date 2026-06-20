import { schema } from '@streamtool/db';
import { ActionForm } from '@/components/ActionForm';
import { db } from '@/lib/db';
import { resolveOriginFromRequestHeaders } from '@/lib/origin';
import { disconnectAccount, saveOAuthApp, saveTikTokAccount } from '@/lib/platforms/actions';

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
  const tiktok = accounts?.get('tiktok:streamer');

  const origin = await resolveOriginFromRequestHeaders();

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
                <span className="mono">dev.twitch.tv/console</span>, add this redirect URI, then
                paste the client ID/secret. One app authorizes both the streamer and bot accounts
                above.
              </div>
            </div>
            <div className="field">
              <label htmlFor="f1_Redirect">Redirect URI</label>
              <input
                id="f1_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/platforms/twitch/connect/callback`}
              />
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
                <b>Bring your own app.</b> Create an OAuth client in Google Cloud Console with the
                YouTube Data API v3 enabled, add this redirect URI, then paste its credentials.
                Streamer and bot each get their own form since YouTube allows separate projects.
              </div>
            </div>
            <div className="field">
              <label htmlFor="f2_Redirect">Redirect URI</label>
              <input
                id="f2_Redirect"
                className="mono"
                readOnly
                value={`${origin}/api/platforms/youtube/connect/callback`}
              />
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

        {/* ---------- TikTok ---------- */}
        <div className="section">
          <div className="section-head">
            <h2>TikTok</h2>
            <span className="meta">no OAuth — TikTok LIVE has no public API</span>
          </div>
          <div className="grid" style={{ marginBottom: 16 }}>
            <AccountCard
              title="Streamer"
              connected={Boolean(tiktok?.username)}
              username={tiktok?.username}
              hint="Reads the public LIVE room for this username"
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
}: {
  title: string;
  connected: boolean;
  username?: string | null;
  connectHref?: string;
  onDisconnect?: () => Promise<void>;
  disabledReason?: string;
  hint?: string;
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
        <span className={`pill ${connected ? 'live' : 'off'}`}>
          {connected ? <span className="dot live" /> : null}
          {connected ? 'connected' : 'not connected'}
        </span>
      </div>
      {hint ? <div className="card-desc">{hint}</div> : null}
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
