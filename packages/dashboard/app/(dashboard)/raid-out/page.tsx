import { ActionForm } from '@/components/ActionForm';
import { AutoRefresh } from '@/components/AutoRefresh';
import { TwitchToolNotices } from '@/components/TwitchToolNotices';
import { core } from '@/lib/core';
import {
  cancelRaidAction,
  saveRaidSettingsAction,
  startRaidAction,
  startRaidVoteAction,
} from '@/lib/twitch-tools-actions';

export const dynamic = 'force-dynamic';

interface Channel {
  login: string;
  name: string;
  game: string;
  title: string;
  viewers: number;
}

interface State {
  raid: {
    status: 'voting' | 'starting' | 'started' | 'cancelled' | 'failed';
    candidates: Channel[];
    targetLogin: string | null;
    endsAt: string | null;
    error: string | null;
    updatedAt: string;
  } | null;
  votes: number[];
  settings: {
    voteSeconds: number;
    voteChoices: number;
    announceMessage: string;
    raidMessage: string;
  };
  scopes: { follows: boolean; raids: boolean };
}

export default async function RaidOutPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error: problem } = await searchParams;
  let state: State | null = null;
  let channels: Channel[] = [];
  let unreachable: string | null = null;
  let listError: string | null = null;

  try {
    state = await core.get<State>('/raid-out');
  } catch (err) {
    unreachable = err instanceof Error ? err.message : 'core unreachable';
  }
  if (state?.scopes.follows) {
    try {
      channels = (await core.get<{ channels: Channel[] }>('/raid-out/live')).channels;
    } catch (err) {
      listError = err instanceof Error ? err.message : 'Could not read the list.';
    }
  }

  const raid = state?.raid;
  const voting = raid?.status === 'voting';
  const counting =
    raid?.status === 'starting' ||
    (raid?.status === 'started' && Date.now() - new Date(raid.updatedAt).getTime() < 120_000);
  const missing = state
    ? [
        ...(state.scopes.follows ? [] : ['user:read:follows']),
        ...(state.scopes.raids ? [] : ['channel:manage:raids']),
      ]
    : [];

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Raid Out</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Pick a live channel you follow, or let chat vote with <code>!pick</code> (switch it on
          under Actions). Croft starts the raid and posts your raid message for viewers to copy.
          Raids are a Twitch feature; the vote also takes YouTube and Kick chat. TikTok chat cannot
          be posted to.
        </p>
        <TwitchToolNotices problem={problem} unreachable={unreachable} missing={missing} />
        {voting || counting ? <AutoRefresh seconds={3} /> : null}

        {raid && state ? (
          <div className="section">
            <div className="section-head">
              <h2>{voting ? 'Vote open' : 'Last raid'}</h2>
              <span className={`pill ${voting || counting ? 'live' : 'off'}`}>{raid.status}</span>
            </div>
            <div className="form-card">
              {voting ? (
                <ul>
                  {raid.candidates.map((c, i) => (
                    <li key={c.login}>
                      <code>!pick {i + 1}</code> {c.name}: <b>{state.votes[i] ?? 0}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>
                  {raid.targetLogin ? `Target: ${raid.targetLogin}. ` : ''}
                  {raid.error ?? ''}
                </p>
              )}
              {voting || counting ? (
                <ActionForm action={cancelRaidAction}>
                  <button type="submit" className="btn danger">
                    {voting ? 'Cancel vote' : 'Cancel raid'}
                  </button>
                </ActionForm>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Live channels you follow</h2>
            <span className="pill off">{channels.length} live</span>
          </div>
          {listError ? (
            <div className="callout danger">
              <div>{listError}</div>
            </div>
          ) : null}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>vote</th>
                  <th>channel</th>
                  <th>game</th>
                  <th>viewers</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => (
                  <tr key={c.login}>
                    <td>
                      <input
                        type="checkbox"
                        form="vote-form"
                        name="login"
                        value={c.login}
                        aria-label={`Put ${c.name} in the vote`}
                      />
                    </td>
                    <td title={c.title}>{c.name}</td>
                    <td>{c.game}</td>
                    <td className="num mono">{c.viewers}</td>
                    <td>
                      <form action={startRaidAction.bind(null, c.login)}>
                        <button type="submit" className="btn secondary">
                          Raid
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
                {channels.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="empty-note">
                      Nobody you follow is live.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <form id="vote-form" action={startRaidVoteAction} style={{ marginTop: 12 }}>
            <button type="submit" className="btn primary" disabled={channels.length < 2 || voting}>
              Start chat vote
            </button>
            <div className="hint">
              Ticked channels go in the vote (up to 5). With none ticked, the most watched ones do.
            </div>
          </form>
        </div>

        {state ? (
          <div className="section">
            <div className="section-head">
              <h2>Settings</h2>
            </div>
            <form action={saveRaidSettingsAction} className="form-card">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="voteSeconds">Vote length (seconds)</label>
                  <input
                    id="voteSeconds"
                    name="voteSeconds"
                    type="number"
                    min={15}
                    max={600}
                    defaultValue={state.settings.voteSeconds}
                  />
                </div>
                <div className="field">
                  <label htmlFor="voteChoices">Channels in an automatic vote</label>
                  <input
                    id="voteChoices"
                    name="voteChoices"
                    type="number"
                    min={2}
                    max={5}
                    defaultValue={state.settings.voteChoices}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="announceMessage">Announcement</label>
                <input
                  id="announceMessage"
                  name="announceMessage"
                  maxLength={450}
                  defaultValue={state.settings.announceMessage}
                />
              </div>
              <div className="field">
                <label htmlFor="raidMessage">Raid message for viewers to copy</label>
                <input
                  id="raidMessage"
                  name="raidMessage"
                  maxLength={450}
                  defaultValue={state.settings.raidMessage}
                />
                <div className="hint">
                  <code>{'{channel}'}</code> and <code>{'{login}'}</code> are replaced with the
                  target.
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </form>
          </div>
        ) : null}
      </div>
    </>
  );
}
