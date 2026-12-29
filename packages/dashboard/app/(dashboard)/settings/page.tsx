import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { oidcEnabled } from '@/lib/auth/oidc';
import { getCurrentUserRole } from '@/lib/authz';
import { db } from '@/lib/db';
import { saveGeneralSettings, saveYoutubeShortsSetting } from '@/lib/settings-actions';
import { RafflePollAliasForm } from './RafflePollAliasForm';
import { RotateTokenButton } from './RotateTokenButton';

const DEFAULT_RAFFLE_ENTER_ALIASES = ['enter'];
const DEFAULT_POLL_VOTE_ALIASES = ['vote'];

// Mirrors packages/core/src/scheduler.ts's DEFAULT_RETENTION_DAYS — duplicated rather than
// imported since core isn't a dependency of the dashboard package (see that file's own comment
// for why 14, not the old 90). Keep both in sync if this value ever changes.
const DEFAULT_RETENTION_DAYS = 14;

// Mirrors packages/core/src/repo/settings.ts's DEFAULT_POINTS_PER_TICK — same "core isn't a
// dependency of the dashboard package" duplication as DEFAULT_RETENTION_DAYS above. This is the
// per-tick (per-minute — see scheduler.ts's WATCHTIME_TICK_MS) rate any platform gets when its
// field below is left blank.
const DEFAULT_WATCH_TIME_RATE = 1;

export default async function SettingsPage() {
  // Page-level gate is a UX nicety, not the real one — every action in settings-actions.ts
  // independently re-checks role via requireExactRoles(['owner']) regardless of what rendered.
  // (Pre-existing gap from #30 — this page never got the same page-level redirect the Users
  // page did — fixed here while touching this page for #31's votekick settings fields.)
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner') redirect('/');

  let config: Record<string, unknown> = {};
  let error: string | null = null;
  try {
    const [row] = await db()
      .select()
      .from(schema.integrations)
      .where(eq(schema.integrations.name, 'dashboard-settings'));
    config = row?.config ?? {};
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  const dbUrl = process.env.DATABASE_URL ?? '';
  const maskedDbUrl = dbUrl.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:••••••@');

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / system</div>
          <h1>Settings</h1>
        </div>
      </div>
      <div className="page">
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>General</h2>
          </div>
          <ActionForm action={saveGeneralSettings} className="form-card">
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox-toggle"
                  name="chatLoggingEnabled"
                  defaultChecked={Boolean(config.chatLoggingEnabled)}
                />
                Log chat messages (Chat Log page, per-session recap)
              </label>
            </div>
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox-toggle"
                  name="eventLoggingEnabled"
                  defaultChecked={Boolean(config.eventLoggingEnabled)}
                />
                Log platform events — subs, raids, donations, predictions, etc. (Analytics recap)
              </label>
            </div>
            <div className="field">
              <label htmlFor="f0_retentionDays">Log retention (days)</label>
              <input
                id="f0_retentionDays"
                name="retentionDays"
                type="number"
                min={1}
                defaultValue={String(config.retentionDays ?? DEFAULT_RETENTION_DAYS)}
              />
              <div className="hint">
                Chat messages and events older than this are pruned automatically. Defaults to{' '}
                {DEFAULT_RETENTION_DAYS} days if left blank or invalid.
              </div>
            </div>
            <div className="field">
              <label htmlFor="f0_currencyLabel">Points/currency name</label>
              <input
                id="f0_currencyLabel"
                name="currencyLabel"
                defaultValue={String(config.currencyLabel ?? '')}
                placeholder="points"
              />
              <div className="hint">
                Shown in !balance/!give/!top and everywhere else the loyalty system mentions your
                currency by name — e.g. set this to "Gems" for "You have 40 Gems." Defaults to
                "points" if left blank.
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f0_votekickThreshold">!votekick — votes needed</label>
                <input
                  id="f0_votekickThreshold"
                  name="votekickThreshold"
                  type="number"
                  min={1}
                  defaultValue={String(config.votekickThreshold ?? 5)}
                />
              </div>
              <div className="field">
                <label htmlFor="f0_votekickWindowSeconds">Vote window (seconds)</label>
                <input
                  id="f0_votekickWindowSeconds"
                  name="votekickWindowSeconds"
                  type="number"
                  min={1}
                  defaultValue={String(
                    typeof config.votekickWindowMs === 'number'
                      ? Math.round(config.votekickWindowMs / 1000)
                      : 60,
                  )}
                />
              </div>
              <div className="field">
                <label htmlFor="f0_votekickTimeoutSeconds">Resulting timeout (seconds)</label>
                <input
                  id="f0_votekickTimeoutSeconds"
                  name="votekickTimeoutSeconds"
                  type="number"
                  min={1}
                  defaultValue={String(config.votekickTimeoutSeconds ?? 600)}
                />
              </div>
            </div>
            <div className="hint">
              How many !votekick votes are needed to pass, how long voting stays open before it
              resets, and how long the resulting real platform timeout lasts. Defaults: 5 votes /
              60s window / 600s (10 min) timeout.
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="f0_watchTimeRate_twitch">Twitch — points per minute</label>
                <input
                  id="f0_watchTimeRate_twitch"
                  name="watchTimeRate_twitch"
                  type="number"
                  min={0}
                  step="any"
                  defaultValue={String(
                    (config.watchTimeRatesPerPlatform as Record<string, unknown> | undefined)
                      ?.twitch ?? DEFAULT_WATCH_TIME_RATE,
                  )}
                />
              </div>
              <div className="field">
                <label htmlFor="f0_watchTimeRate_tiktok">TikTok — points per minute</label>
                <input
                  id="f0_watchTimeRate_tiktok"
                  name="watchTimeRate_tiktok"
                  type="number"
                  min={0}
                  step="any"
                  defaultValue={String(
                    (config.watchTimeRatesPerPlatform as Record<string, unknown> | undefined)
                      ?.tiktok ?? DEFAULT_WATCH_TIME_RATE,
                  )}
                />
              </div>
              <div className="field">
                <label htmlFor="f0_watchTimeRate_youtube">YouTube — points per minute</label>
                <input
                  id="f0_watchTimeRate_youtube"
                  name="watchTimeRate_youtube"
                  type="number"
                  min={0}
                  step="any"
                  defaultValue={String(
                    (config.watchTimeRatesPerPlatform as Record<string, unknown> | undefined)
                      ?.youtube ?? DEFAULT_WATCH_TIME_RATE,
                  )}
                />
              </div>
            </div>
            <div className="hint">
              Loyalty points awarded per minute of active watch-time, per platform (viewers tracked
              via join/leave presence — see the Chat Log page's active-viewer tracking). YouTube's
              rate is best-effort: YouTube has no reliable per-viewer presence API (no join/leave
              equivalent — same limitation as !followage, see docs/install/setup-guide.md), so this rate only
              applies if/when presence data becomes available for it. Defaults to{' '}
              {DEFAULT_WATCH_TIME_RATE} point/minute for any platform left blank.
            </div>
            <div className="field">
              <label htmlFor="f0_automodWarningsAllowed">
                Automod — warnings before real action
              </label>
              <input
                id="f0_automodWarningsAllowed"
                name="automodWarningsAllowed"
                type="number"
                min={1}
                defaultValue={String(config.automodWarningsAllowed ?? 3)}
              />
            </div>
            <div className="hint">
              How many times a viewer can trip a delete/timeout Auto-Moderation rule (see the
              Auto-Moderation page) before the configured action actually fires — earlier trips just
              get a chat warning instead. Resets after 1 hour of no new trips. Default: 3. A
              &quot;warn&quot;-action rule always just warns, regardless of this setting.
            </div>
            <div className="field">
              <label htmlFor="f1_Ollama">Ollama URL</label>
              <input
                id="f1_Ollama"
                name="ollamaUrl"
                defaultValue={String(config.ollamaUrl ?? process.env.OLLAMA_URL ?? '')}
                placeholder="http://ollama:11434"
              />
            </div>
            <div className="field">
              <label htmlFor="f2_public">public-api base URL</label>
              <input
                id="f2_public"
                name="publicApiBaseUrl"
                defaultValue={String(config.publicApiBaseUrl ?? '')}
                placeholder="https://api.zoestreams.tv"
              />
              <div className="hint">
                Where the standalone public-api service (Phase 14) is reachable, once deployed.
              </div>
            </div>
            <button type="submit" className="btn primary">
              Save
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>YouTube Multi-Broadcast &amp; Shorts</h2>
          </div>
          <ActionForm action={saveYoutubeShortsSetting} className="form-card">
            <div className="field">
              <label htmlFor="f_youtubeShortsBroadcastId">
                Vertical (Shorts) broadcast picked by hand
              </label>
              <select
                id="f_youtubeShortsBroadcastId"
                name="youtubeShortsBroadcastId"
                defaultValue={String(config.youtubeShortsBroadcastId ?? '')}
              >
                <option value="">None (recognised by its stream key)</option>
                {Array.isArray(config.youtubeActiveBroadcasts) &&
                  config.youtubeActiveBroadcasts.map(
                    (b: { id: string; liveChatId: string; title?: string }) => (
                      <option key={b.id} value={b.id}>
                        {b.title ? `${b.title} (${b.id})` : b.id}
                      </option>
                    ),
                  )}
              </select>
              <div className="hint">
                Usually not needed: set the vertical stream key on the Stream page once, and Croft
                recognises the vertical broadcast every time. A broadcast picked here comes first
                while it is live or scheduled. It gets the vertical title: your own one, or the main
                title with the prefix and suffix saved on the Stream page.
              </div>
            </div>
            <button type="submit" className="btn primary">
              Save Shorts Broadcast
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Raffle &amp; Poll Aliases</h2>
          </div>
          <RafflePollAliasForm
            raffleEnterAliases={
              Array.isArray(config.raffleEnterAliases)
                ? config.raffleEnterAliases.map(String)
                : DEFAULT_RAFFLE_ENTER_ALIASES
            }
            pollVoteAliases={
              Array.isArray(config.pollVoteAliases)
                ? config.pollVoteAliases.map(String)
                : DEFAULT_POLL_VOTE_ALIASES
            }
          />
        </div>

        <div className="section">
          <div className="section-head">
            <h2>public-api service token</h2>
          </div>
          <div className="form-card">
            <p className="hint" style={{ marginTop: 0 }}>
              public-api authenticates to core with this bearer token. Rotating it invalidates the
              old one immediately — update public-api&apos;s own config after rotating.
            </p>
            <RotateTokenButton />
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Login methods</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>method</th>
                  <th>status</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Local (username/password)</td>
                  <td>
                    <span className="pill live">
                      <span className="dot live" />
                      always available
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>Twitch OAuth</td>
                  <td>
                    <span className="pill off">configured on the Platforms page</span>
                  </td>
                </tr>
                <tr>
                  <td>YouTube OAuth</td>
                  <td>
                    <span className="pill off">configured on the Platforms page</span>
                  </td>
                </tr>
                <tr>
                  <td>Single sign-on (OIDC)</td>
                  <td>
                    <span className={`pill ${oidcEnabled() ? 'live' : 'off'}`}>
                      {oidcEnabled() ? <span className="dot live" /> : null}
                      {oidcEnabled() ? 'enabled' : 'set REALM_URL / CLIENT_ID / CLIENT_SECRET'}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Infrastructure</h2>
          </div>
          <div className="table-wrap">
            <table>
              <tbody>
                <tr>
                  <td>Postgres connection string</td>
                  <td className="mono">{maskedDbUrl || 'not set'}</td>
                </tr>
                <tr>
                  <td>Redis URL</td>
                  <td className="mono">{process.env.REDIS_URL ?? 'not set'}</td>
                </tr>
                <tr>
                  <td>Core service URL</td>
                  <td className="mono">{process.env.CORE_URL ?? 'http://core:4000'}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="hint">
            These come from environment variables set at deploy time — edit your .env / Helm values
            to change them.
          </p>
        </div>
      </div>
    </>
  );
}
