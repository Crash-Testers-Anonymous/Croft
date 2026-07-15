import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { Toggle } from '@/components/Toggle';
import { toggleIntegration, togglePersona } from '@/lib/actions-shared';
import { db } from '@/lib/db';
import { getHomeFeedData } from '@/lib/home-feed-data';
import { HomeFeed } from './HomeFeed';

async function getOverviewData() {
  const [integrations, personas, platformAccounts, actions, rewardItems, redemptions30d] =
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
    ]);

  return { integrations, personas, platformAccounts, actions, rewardItems, redemptions30d };
}

export default async function OverviewPage() {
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

  const actionsEnabled = data?.actions.filter((a) => a.enabled).length ?? 0;
  const platformsConnected = data?.platformAccounts.filter((p) => p.connectedAt).length ?? 0;
  const rewardsEnabled = data?.rewardItems.filter((r) => r.enabled).length ?? 0;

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
