import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { UploadForm } from '@/components/UploadForm';
import { getCurrentUserRole } from '@/lib/authz';
import { overlayPublicUrl, overlaysApi } from '@/lib/overlays';
import {
  createOverlayFromHtml,
  deleteUserOverlay,
  resetTipCup,
  saveCreditsConfig,
  saveTipCupConfig,
} from '@/lib/overlays-actions';
import {
  type OverlayAsset,
  type OverlaySettingsEntry,
  OverlaySettingsSection,
} from './OverlaySettings';
import { TestFireOverlay } from './TestFireOverlay';

interface OverlayEntry {
  name: string;
  type: 'builtin' | 'user';
  url: string;
  eventTypes: string[] | '*';
}
interface TipCupConfig {
  resetPeriod: string;
  timezone: string;
  goalUnits: number;
  unitLabel: string;
  conversionRates: Record<string, number>;
}
interface TipCupTotal {
  total: number;
  goal: number;
  unitLabel: string;
  periodKey: string;
}
interface CreditsConfig {
  topPointsCount: number;
  topChattersCount: number;
  recentSupportersCount: number;
  scrollSpeedPxPerSec: number;
}

export default async function OverlaysPage() {
  // Page-level gate, same shape as the Settings/Users pages. Every action in overlays-actions.ts
  // already re-checks requireRole('editor') on its own — what those checks DON'T cover is the
  // page's own content: overlayPublicUrl() embeds OVERLAYS_TOKEN in every browser-source URL,
  // and that token authorises every overlay write route (upload HTML/JS that OBS executes,
  // fake alerts, tip-cup reset, delete). Rendering it to a viewer/mod handed them an editor's
  // authority through the back door.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let overlays: OverlayEntry[] = [];
  let tipCupConfig: TipCupConfig | null = null;
  let tipCupTotal: TipCupTotal | null = null;
  let creditsConfig: CreditsConfig | null = null;
  let settings: OverlaySettingsEntry[] = [];
  let assets: OverlayAsset[] = [];
  let error: string | null = null;

  try {
    [overlays, tipCupConfig, tipCupTotal] = await Promise.all([
      overlaysApi.get<OverlayEntry[]>('/overlays'),
      overlaysApi.get<TipCupConfig>('/overlays/tip-cup/config'),
      overlaysApi.get<TipCupTotal>('/overlays/tip-cup/total'),
    ]);
    const creditsSnapshot = await overlaysApi.get<{ config: CreditsConfig }>(
      '/overlays/credits/snapshot',
    );
    creditsConfig = creditsSnapshot.config;
    [settings, assets] = await Promise.all([
      overlaysApi.get<OverlaySettingsEntry[]>('/overlays/settings'),
      overlaysApi.get<OverlayAsset[]>('/overlays/assets'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the overlays service.';
  }

  const pct =
    tipCupTotal && tipCupTotal.goal > 0
      ? Math.min(100, (tipCupTotal.total / tipCupTotal.goal) * 100)
      : 0;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Overlays</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Copy a URL into OBS as a Browser Source, or test-fire an alert without waiting for the
          real event.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Available overlays</h2>
            <span className="meta">{overlays.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>type</th>
                  <th>browser source url</th>
                  <th>events</th>
                  <th />
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {overlays.map((o) => (
                  <tr key={o.name}>
                    <td>{o.name}</td>
                    <td className="mono">{o.type}</td>
                    <td className="mono">{overlayPublicUrl(o.url)}</td>
                    <td className="mono">
                      {o.eventTypes === '*' ? 'any' : o.eventTypes.join(', ')}
                    </td>
                    <td>
                      <a
                        className="link-btn"
                        href={overlayPublicUrl(o.url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Preview
                      </a>
                    </td>
                    <td>
                      <TestFireOverlay name={o.name} />
                    </td>
                    <td>
                      {o.type === 'user' ? (
                        <ActionForm action={deleteUserOverlay.bind(null, o.name)}>
                          <button
                            type="submit"
                            className="link-btn"
                            style={{ color: 'var(--danger)' }}
                          >
                            Delete
                          </button>
                        </ActionForm>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {overlays.length === 0 && !error ? (
                  <tr>
                    <td colSpan={7} className="empty-note">
                      No overlays found.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        {overlays.some((o) => o.name === 'chat-box') ? (
          <div className="section">
            <div className="section-head">
              <h2>Chat overlay — per-platform Browser Sources</h2>
              <span className="meta">
                add each of these as its own Browser Source in OBS to split chat by platform
              </span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>shows</th>
                    <th>browser source url</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {[
                    { label: 'All platforms (default)', platforms: null },
                    { label: 'Twitch only', platforms: 'twitch' },
                    { label: 'YouTube only', platforms: 'youtube' },
                    { label: 'TikTok only', platforms: 'tiktok' },
                  ].map((variant) => {
                    const url = overlayPublicUrl(
                      '/overlays/chat-box',
                      variant.platforms ? { platforms: variant.platforms } : undefined,
                    );
                    return (
                      <tr key={variant.label}>
                        <td>{variant.label}</td>
                        <td className="mono">{url}</td>
                        <td>
                          <a className="link-btn" href={url} target="_blank" rel="noreferrer">
                            Preview
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="hint" style={{ marginTop: 10 }}>
              Any combination works too — append <code>?platforms=twitch,youtube</code> for a custom
              mix, comma-separated, to the base chat-box URL above. Add <code>&amp;fade=10</code>{' '}
              (seconds — combine with <code>?</code> if it&apos;s the only param, e.g.{' '}
              <code>?fade=10</code>) to change how long a message stays before fading out, or{' '}
              <code>fade=0</code> to disable fading entirely. Default is 25s.
            </p>
          </div>
        ) : null}

        {overlays.some((o) => o.name === 'alert-box') ? (
          <div className="section">
            <div className="section-head">
              <h2>Alert box — customization</h2>
              <span className="meta">
                append params to the alert-box URL, no file editing needed
              </span>
            </div>
            <p className="hint">
              Sounds, pictures, texts and amount tiers are on the <a href="/alerts">Alerts</a> page.{' '}
              <code>?duration=8</code> — how long an alert stays up, in seconds (default 5).{' '}
              <code>&amp;volume=50</code> — sound volume in percent. <code>&amp;bg=1a1a2e</code> —
              card background color, hex without <code>#</code>. <code>&amp;text=ffcc00</code> —
              text color, hex without <code>#</code>. Combine with <code>&amp;</code>, e.g.{' '}
              <code className="mono">
                {overlayPublicUrl('/overlays/alert-box', {
                  duration: '8',
                  bg: '1a1a2e',
                  text: 'ffcc00',
                })}
              </code>
            </p>
          </div>
        ) : null}

        {overlays.some((o) => o.name === 'first-time-chatter') ? (
          <div className="section">
            <div className="section-head">
              <h2>First-time chatter — customization</h2>
              <span className="meta">
                fires a &quot;hi&quot; banner the first time someone chats this stream session,
                across Twitch/YouTube/TikTok
              </span>
            </div>
            <p className="hint">
              &quot;First time&quot; resets every stream (on the first platform to go live), not
              first-time-ever. <code>?duration=8</code> — how long the banner stays up, in seconds
              (default 5). <code>&amp;bg=1a1a2e</code> — card background color, hex without{' '}
              <code>#</code>. <code>&amp;text=ffcc00</code> — text color, hex without <code>#</code>
              . Combine with <code>&amp;</code>, e.g.{' '}
              <code className="mono">
                {overlayPublicUrl('/overlays/first-time-chatter', {
                  duration: '8',
                  bg: '1a1a2e',
                  text: 'ffcc00',
                })}
              </code>
            </p>
          </div>
        ) : null}

        <OverlaySettingsSection
          overlays={settings.filter((s) => s.overlay !== 'theme')}
          assets={assets}
        />

        <div className="section">
          <div className="section-head">
            <h2>New custom overlay</h2>
            <span className="meta">
              shows up above and is watched for changes — no restart needed
            </span>
          </div>
          <p className="hint" style={{ marginBottom: 14 }}>
            New to building overlays? The built-in{' '}
            <a href={overlayPublicUrl('/overlays/custom')} target="_blank" rel="noreferrer">
              custom
            </a>{' '}
            overlay above is a real, working example — view its page source for a fully-commented
            walkthrough of the <code>streamtool.js</code> API, the event shape, and a working
            alert-banner + debug-log pattern you can copy. Test-fire a <code>follow</code> from the
            table above to see it react live.
          </p>
          <div className="grid">
            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Write HTML directly
              </div>
              <ActionForm action={createOverlayFromHtml}>
                <div className="field">
                  <label htmlFor="ov1_name">Name</label>
                  <input id="ov1_name" name="name" required placeholder="my-overlay" />
                </div>
                <div className="field">
                  <label htmlFor="ov1_html">HTML</label>
                  <textarea
                    id="ov1_html"
                    name="html"
                    rows={8}
                    className="mono"
                    required
                    placeholder="<div>hello stream</div>"
                  />
                  <div className="hint">
                    streamtool.js is injected automatically — no need to add it yourself.
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Create overlay
                </button>
              </ActionForm>
            </div>

            <div className="form-card" style={{ maxWidth: 'none' }}>
              <div className="label" style={{ marginBottom: 10 }}>
                Upload files
              </div>
              <UploadForm kind="overlay">
                <div className="field">
                  <label htmlFor="ov2_name">Name</label>
                  <input id="ov2_name" name="name" required placeholder="my-overlay" />
                </div>
                <div className="field">
                  <label htmlFor="ov2_files">Files</label>
                  <input id="ov2_files" name="files" type="file" multiple required />
                  <div className="hint">
                    Must include an <code>index.html</code> — add any sibling CSS/JS/images
                    alongside it in the same selection.
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Upload overlay
                </button>
              </UploadForm>
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Tip-cup / support meter</h2>
          </div>
          {tipCupTotal ? (
            <div className="flowcard" style={{ marginBottom: 14 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                  fontSize: 13,
                }}
              >
                <span>
                  {tipCupTotal.unitLabel}
                  {tipCupTotal.total.toLocaleString()} raised
                </span>
                <span className="mono" style={{ color: 'var(--text-faint)' }}>
                  goal {tipCupTotal.unitLabel}
                  {tipCupTotal.goal.toLocaleString()}
                </span>
              </div>
              <div className="meter">
                <i style={{ width: `${pct}%` }} />
              </div>
              <ActionForm action={resetTipCup} style={{ marginTop: 10 }}>
                <button type="submit" className="btn danger">
                  Manual reset
                </button>
              </ActionForm>
            </div>
          ) : null}
          {tipCupConfig ? (
            <ActionForm action={saveTipCupConfig} className="form-card">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f1_Reset">Reset period</label>
                  <select id="f1_Reset" name="resetPeriod" defaultValue={tipCupConfig.resetPeriod}>
                    <option value="session">session</option>
                    <option value="daily">daily</option>
                    <option value="monthly">monthly</option>
                    <option value="all-time">all-time</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="f2_Timezone">Timezone (IANA)</label>
                  <input
                    id="f2_Timezone"
                    name="timezone"
                    defaultValue={tipCupConfig.timezone}
                    placeholder="America/Los_Angeles"
                  />
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f3_Goal">Goal</label>
                  <input
                    id="f3_Goal"
                    name="goalUnits"
                    type="number"
                    min={1}
                    defaultValue={tipCupConfig.goalUnits}
                  />
                </div>
                <div className="field">
                  <label htmlFor="f4_Unit">Unit label</label>
                  <input
                    id="f4_Unit"
                    name="unitLabel"
                    defaultValue={tipCupConfig.unitLabel}
                    placeholder="$"
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="f5_Per">Per-source conversion rates (JSON)</label>
                <textarea
                  id="f5_Per"
                  name="conversionRates"
                  rows={3}
                  className="mono"
                  defaultValue={JSON.stringify(tipCupConfig.conversionRates, null, 2)}
                />
                <div className="hint">
                  e.g. {'{"bits": 0.01, "superchat": 1}'} — units converted to unitLabel before
                  adding to the total
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </ActionForm>
          ) : null}
        </div>

        <div className="section">
          <div className="section-head">
            <h2>End credits roll</h2>
          </div>
          <p className="hint" style={{ marginBottom: 12 }}>
            All-time points leaderboard, top chatters this stream, and recent
            subs/gifts/cheers/donations/follows — see the <code>/overlays/credits</code> browser
            source. Add clip files under Clips (BRB) if you want a filler video too.
          </p>
          {creditsConfig ? (
            <ActionForm action={saveCreditsConfig} className="form-card">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f6_TopPoints">All-time points shown</label>
                  <input
                    id="f6_TopPoints"
                    name="topPointsCount"
                    type="number"
                    min={1}
                    defaultValue={creditsConfig.topPointsCount}
                  />
                </div>
                <div className="field">
                  <label htmlFor="f7_TopChatters">Top chatters shown</label>
                  <input
                    id="f7_TopChatters"
                    name="topChattersCount"
                    type="number"
                    min={1}
                    defaultValue={creditsConfig.topChattersCount}
                  />
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f8_RecentSupporters">Recent supporters shown</label>
                  <input
                    id="f8_RecentSupporters"
                    name="recentSupportersCount"
                    type="number"
                    min={1}
                    defaultValue={creditsConfig.recentSupportersCount}
                  />
                </div>
                <div className="field">
                  <label htmlFor="f9_ScrollSpeed">Scroll speed (px/sec)</label>
                  <input
                    id="f9_ScrollSpeed"
                    name="scrollSpeedPxPerSec"
                    type="number"
                    min={1}
                    defaultValue={creditsConfig.scrollSpeedPxPerSec}
                  />
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </ActionForm>
          ) : null}
        </div>
      </div>
    </>
  );
}
