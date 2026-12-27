import { schema } from '@streamtool/db';
import { desc, eq, ne } from 'drizzle-orm';
import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { toggleIntegration, togglePersona } from '@/lib/actions-shared';
import { db } from '@/lib/db';
import { getHomeFeedData } from '@/lib/home-feed-data';
import { getOverviewStats, parseMonthParam } from '@/lib/overview-stats';
import { updateStreamTitle } from '@/lib/stream-info-actions';
import { HomeFeed } from './HomeFeed';

async function getOverviewData() {
  const results = schema.streamTitleResults;
  const [integrations, personas, platformAccounts, actions, rewardItems, redemptions30d, pushed] =
    await Promise.all([
      db().select().from(schema.integrations),
      db().select().from(schema.personas),
      db()
        .select()
        .from(schema.platformAccounts)
        .where(eq(schema.platformAccounts.role, 'streamer')),
      db().select().from(schema.actions),
      db().select().from(schema.redemptionStoreItems),
      db().select().from(schema.redemptionLog),
      db()
        .select({ id: results.id })
        .from(results)
        .where(ne(results.title, ''))
        .orderBy(desc(results.id))
        .limit(1),
    ]);

  return {
    integrations,
    personas,
    platformAccounts,
    actions,
    rewardItems,
    redemptions30d,
    lastPush: pushed[0]?.id,
  };
}

function shiftMonth(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const { month: monthParam } = await searchParams;
  const { start: monthStart, end: monthEnd, key: monthKey } = parseMonthParam(monthParam);

  let data: Awaited<ReturnType<typeof getOverviewData>> | null = null;
  let error: string | null = null;
  try {
    data = await getOverviewData();
  } catch (err) {
    error = err instanceof Error ? err.message : 'Failed to load overview data';
  }

  // Fetched separately from the rest of the page — HomeFeed re-fetches this on its own polling
  // cadence, so it shouldn't hold up (or be entangled with) the stats/integrations/personas load.
  let homeFeedData: Awaited<ReturnType<typeof getHomeFeedData>> | null = null;
  try {
    homeFeedData = await getHomeFeedData();
  } catch {
    // HomeFeed has no data to seed with — it renders nothing until its own polling succeeds.
  }

  let streamStats: Awaited<ReturnType<typeof getOverviewStats>> | null = null;
  let streamStatsError: string | null = null;
  try {
    streamStats = await getOverviewStats(monthStart, monthEnd);
  } catch (err) {
    streamStatsError = err instanceof Error ? err.message : 'Failed to load stream stats';
  }

  const actionsEnabled = data?.actions.filter((a) => a.enabled).length ?? 0;
  const platformsConnected = data?.platformAccounts.filter((p) => p.connectedAt).length ?? 0;
  const rewardsEnabled = data?.rewardItems.filter((r) => r.enabled).length ?? 0;
  const settings = data?.integrations.find((i) => i.name === 'dashboard-settings')?.config ?? {};
  // A field for the vertical title only makes sense when there is a vertical stream to name.
  const hasVertical =
    data?.platformAccounts.some((a) => a.platform === 'youtube' && a.connectedAt) &&
    Boolean(
      settings.youtubeVerticalStreamId ||
        settings.youtubeShortsBroadcastId ||
        (settings.youtubeCroftBroadcasts as { vertical: boolean }[] | undefined)?.some(
          (b) => b.vertical,
        ),
    );

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel</div>
          <h1>Overview</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Every connection and feature in one place — flip anything on or off here, or open its page
          to configure it in depth. Recent activity below merges events from every connected
          platform and integration into one feed.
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
            <div>
              <b>Database unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Stream stats</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Link href={`/?month=${shiftMonth(monthKey, -1)}`} className="link-btn">
                ← prev
              </Link>
              <span className="meta" style={{ minWidth: 120, textAlign: 'center' }}>
                {MONTH_FORMAT.format(monthStart)}
              </span>
              <Link href={`/?month=${shiftMonth(monthKey, 1)}`} className="link-btn">
                next →
              </Link>
            </div>
          </div>

          {streamStatsError ? (
            <div className="callout danger">
              <div>{streamStatsError}</div>
            </div>
          ) : null}

          {streamStats ? (
            <>
              <div className="stats compact">
                <div className="stat">
                  <div className="label">Followers</div>
                  <div className="value mono">{streamStats.followers.toLocaleString()}</div>
                </div>
                <div className="stat">
                  <div className="label">Subscribers</div>
                  <div className="value mono">{streamStats.subscribers.toLocaleString()}</div>
                </div>
                <div className="stat">
                  <div className="label">Members</div>
                  <div className="value mono">{streamStats.members.toLocaleString()}</div>
                </div>
                <div className="stat">
                  <div className="label">Bits</div>
                  <div className="value mono">{streamStats.bits.toLocaleString()}</div>
                </div>
                <div className="stat">
                  <div className="label">Tips</div>
                  <div className="value mono">
                    {streamStats.tips.unitLabel}
                    {streamStats.tips.total.toLocaleString()}
                  </div>
                </div>
                <div className="stat">
                  <div className="label">TikTok gifts</div>
                  <div className="value mono">
                    {streamStats.tiktokGifts.unitLabel}
                    {streamStats.tiktokGifts.total.toLocaleString()}
                  </div>
                </div>
                <div className="stat">
                  <div className="label">Raids</div>
                  <div className="value mono">
                    {streamStats.raids.toLocaleString()}{' '}
                    <span style={{ color: 'var(--text-faint)', fontWeight: 600 }}>
                      / {streamStats.raidViewers.toLocaleString()} viewers
                    </span>
                  </div>
                </div>
                <div className="stat">
                  <div className="label">Redemptions</div>
                  <div className="value mono">{streamStats.redemptions.toLocaleString()}</div>
                </div>
              </div>

              <p className="hint" style={{ marginTop: 10 }}>
                Sponsorships (recurring memberships beyond the count above) and merch aren't shown —
                nothing in this stack logs a StreamEvent for either yet.
              </p>
            </>
          ) : null}
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Quick settings</h2>
            <span className="meta">
              updates every connected Twitch, YouTube and Kick title at once ·{' '}
              <a href="/stream" className="link-btn">
                results and scheduling →
              </a>
            </span>
          </div>
          <ActionForm action={updateStreamTitle} className="form-card" style={{ maxWidth: 480 }}>
            <div className="field">
              <label htmlFor="stream_title">Stream title</label>
              <input id="stream_title" name="title" required placeholder="Playing something fun" />
            </div>
            {hasVertical ? (
              <div className="field">
                <label htmlFor="stream_vertical_title">
                  Title for the vertical stream (optional)
                </label>
                {/* Keyed by the last push: an own vertical title is for one push only. */}
                <input
                  key={data?.lastPush}
                  id="stream_vertical_title"
                  name="verticalTitle"
                  maxLength={100}
                />
              </div>
            ) : null}
            <button type="submit" className="btn primary">
              Update
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>System status</h2>
          </div>
          <div className="stats">
            <div className="stat">
              <div className="label">Actions enabled</div>
              <div className="value mono">
                {actionsEnabled}{' '}
                <span style={{ color: 'var(--text-faint)', fontWeight: 600 }}>
                  / {data?.actions.length ?? 0}
                </span>
              </div>
            </div>
            <div className="stat">
              <div className="label">Platforms connected</div>
              <div className="value mono">
                {platformsConnected}{' '}
                <span style={{ color: 'var(--text-faint)', fontWeight: 600 }}>/ 3</span>
              </div>
            </div>
            <div className="stat">
              <div className="label">Rewards active</div>
              <div className="value mono">
                {rewardsEnabled}{' '}
                <span style={{ color: 'var(--text-faint)', fontWeight: 600 }}>
                  / {data?.rewardItems.length ?? 0}
                </span>
              </div>
            </div>
            <div className="stat">
              <div className="label">Redemptions logged</div>
              <div className="value mono">{data?.redemptions30d.length ?? 0}</div>
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Recent activity</h2>
            <span className="meta">
              follows, subs, cheers, raids, redemptions, and more — merged across every connected
              platform and integration
            </span>
          </div>
          {homeFeedData ? (
            <HomeFeed initialData={homeFeedData} />
          ) : (
            <div className="callout danger">
              <div>Could not load recent activity.</div>
            </div>
          )}
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Integrations</h2>
            <span className="meta">
              click a switch to enable / disable — no need to open the page
            </span>
          </div>
          <div className="grid">
            {data?.integrations.length ? (
              data.integrations.map((i) => (
                <div className={`card ${i.enabled ? '' : 'off'}`} key={i.id}>
                  <div className="card-top">
                    <div className="card-id">
                      <div className="card-icon">
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />
                          <rect x="7" y="7" width="10" height="10" rx="2" />
                        </svg>
                      </div>
                      <div>
                        <div className="card-name">{i.name}</div>
                      </div>
                    </div>
                    <Toggle
                      id={i.id}
                      defaultOn={i.enabled}
                      action={toggleIntegration}
                      label={`Toggle ${i.name}`}
                    />
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-note">
                No integrations configured yet — add one on the Integrations page.
              </div>
            )}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>AI Personas</h2>
          </div>
          <div className="grid">
            {data?.personas.length ? (
              data.personas.map((p) => (
                <div className={`card ${p.enabled ? '' : 'off'}`} key={p.id}>
                  <div className="card-top">
                    <div className="card-id">
                      <div className="card-icon">
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <circle cx="12" cy="8" r="3.2" />
                          <path d="M5 21c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5" />
                        </svg>
                      </div>
                      <div>
                        <div className="card-name">{p.name}</div>
                        <div className="card-kind">{p.ollamaModel}</div>
                      </div>
                    </div>
                    <Toggle
                      id={p.id}
                      defaultOn={p.enabled}
                      action={togglePersona}
                      label={`Toggle ${p.name}`}
                    />
                  </div>
                </div>
              ))
            ) : (
              <div className="empty-note">
                No personas configured yet — add one on the AI Personas page.
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
