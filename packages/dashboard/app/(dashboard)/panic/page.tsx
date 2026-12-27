import { AutoRefresh } from '@/components/AutoRefresh';
import { LocalTime } from '@/components/LocalTime';
import { TwitchToolNotices } from '@/components/TwitchToolNotices';
import { core } from '@/lib/core';
import {
  liftRemovalsAction,
  removeSelectedAction,
  savePanicSettingsAction,
  startPanicAction,
  undoPanicAction,
} from '@/lib/twitch-tools-actions';

export const dynamic = 'force-dynamic';

interface State {
  active: boolean;
  panic: { reason: string; startedAt: string; warnings: string[] } | null;
  accounts: {
    id: number;
    platform: string;
    username: string;
    reason: 'follow' | 'burst' | 'flood';
    removedAt: string | null;
    removal: 'timeout' | 'ban' | null;
    pending: string | null;
    error: string | null;
  }[];
  job: { running: boolean; lifting: boolean; total: number; done: number; failed: number };
  settings: Record<string, number | boolean | string | null>;
  scopes: { shield: boolean; chat: boolean };
}

const WHY = {
  follow: 'new follower, nothing else known',
  burst: 'followed in a burst, nothing else known',
  flood: 'posted the repeated message, nothing else known',
};
const DID = { timeout: 'timed out', ban: 'banned' };

const NUMBERS = [
  ['followThreshold', 'Follows that trip it', 3, 500],
  ['followWindowSeconds', '...within seconds', 10, 600],
  ['messageThreshold', 'Accounts posting the same message', 3, 100],
  ['messageWindowSeconds', '...within seconds', 5, 300],
  ['messageMinLength', 'Ignore messages shorter than (letters)', 4, 200],
  ['raidGraceSeconds', 'Automatic triggers wait after an incoming raid (seconds)', 0, 1800],
  ['lookbackSeconds', 'List accounts that arrived in the last (seconds)', 30, 1800],
] as const;

export default async function PanicPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error: problem } = await searchParams;
  let state: State | null = null;
  let unreachable: string | null = null;
  try {
    state = await core.get<State>('/panic');
  } catch (err) {
    unreachable = err instanceof Error ? err.message : 'core unreachable';
  }
  const missing = state
    ? [
        ...(state.scopes.shield ? [] : ['moderator:manage:shield_mode']),
        ...(state.scopes.chat ? [] : ['moderator:manage:chat_settings']),
      ]
    : [];
  const left = state?.accounts.filter((a) => !a.removedAt) ?? [];

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Panic Button</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          For hate raids and follow bots. One press mutes alerts and TTS, switches on Twitch Shield
          Mode and lists strangers from the wave. Undo puts back what Croft changed. Moderators can
          type <code>!panic</code> and <code>!panic off</code> once you switch <code>!panic</code>{' '}
          on under Actions. Shield Mode and chat settings exist on Twitch only; on YouTube, TikTok
          and Kick use their own tools. Accounts can be removed on Twitch and YouTube.
        </p>
        <TwitchToolNotices problem={problem} unreachable={unreachable} missing={missing} />
        {state?.active || state?.job.running ? <AutoRefresh seconds={5} /> : null}

        {state ? (
          <>
            <div className="section">
              <div className="section-head">
                <h2>{state.active ? 'Panic mode is on' : 'All calm'}</h2>
                <span className={`pill ${state.active ? 'warn' : 'off'}`}>
                  {state.active ? 'panic' : 'off'}
                </span>
              </div>
              <div className="form-card">
                {state.active && state.panic ? (
                  <>
                    <p>
                      {state.panic.reason}, <LocalTime value={state.panic.startedAt} time />
                    </p>
                    <form action={undoPanicAction.bind(null, false)}>
                      <button type="submit" className="btn primary">
                        Undo: back to normal
                      </button>
                    </form>
                  </>
                ) : (
                  <form action={startPanicAction}>
                    <button
                      type="submit"
                      className="btn danger"
                      style={{ fontSize: 24, padding: '18px 36px' }}
                    >
                      PANIC
                    </button>
                  </form>
                )}
                {state.panic?.warnings.map((w) => (
                  <div className="callout danger" key={w}>
                    <div>{w}</div>
                  </div>
                ))}
                {state.active && state.panic?.warnings.length ? (
                  <form action={undoPanicAction.bind(null, true)}>
                    <button type="submit" className="btn secondary">
                      Close anyway (I will fix Twitch by hand)
                    </button>
                  </form>
                ) : null}
              </div>
            </div>

            {state.accounts.length ? (
              <div className="section">
                <div className="section-head">
                  <h2>Accounts from the wave</h2>
                  <span className="pill off">{left.length} left</span>
                </div>
                <p className="hint">
                  Only strangers are listed: no earlier chat, follow, points, watch time, sub, VIP
                  or mod that Croft knows of. Read the list first. Only ticked accounts are removed.
                  A timeout lasts two weeks on Twitch and one day on YouTube.
                </p>
                {state.job.running || state.job.total ? (
                  <p role="status">
                    {state.job.lifting ? 'Lifting' : 'Removing'}: {state.job.done} of{' '}
                    {state.job.total}
                    {state.job.failed ? `, ${state.job.failed} failed` : ''}
                    {state.job.running ? '…' : ', finished.'}
                  </p>
                ) : null}
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th />
                        <th>account</th>
                        <th>platform</th>
                        <th>why listed</th>
                        <th>result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.accounts.map((a) => (
                        <tr key={a.id}>
                          <td>
                            {a.removedAt ? null : (
                              <input
                                type="checkbox"
                                form="remove-form"
                                name="account"
                                value={a.id}
                                defaultChecked={a.reason !== 'follow'}
                                aria-label={`Select ${a.username}`}
                              />
                            )}
                          </td>
                          <td>{a.username}</td>
                          <td className="mono">{a.platform}</td>
                          <td>{WHY[a.reason]}</td>
                          <td>
                            {a.pending
                              ? 'waiting'
                              : (a.error ??
                                (a.removedAt ? (a.removal ? DID[a.removal] : 'already gone') : ''))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <form id="remove-form">
                  <button
                    type="submit"
                    className="btn secondary"
                    formAction={removeSelectedAction.bind(null, 'timeout')}
                    formNoValidate
                    disabled={!left.length || state.job.running}
                  >
                    Time out ticked
                  </button>{' '}
                  <label>
                    <input type="checkbox" style={{ width: 'auto' }} required /> permanent
                  </label>{' '}
                  <button
                    type="submit"
                    className="btn danger"
                    formAction={removeSelectedAction.bind(null, 'ban')}
                    disabled={!left.length || state.job.running}
                  >
                    Ban ticked for good
                  </button>
                </form>
                {state.accounts.some((a) => a.removal) ? (
                  <form action={liftRemovalsAction}>
                    <button type="submit" className="btn secondary" disabled={state.job.running}>
                      Undo removals
                    </button>
                  </form>
                ) : null}
              </div>
            ) : null}

            <div className="section">
              <div className="section-head">
                <h2>Settings</h2>
              </div>
              <form action={savePanicSettingsAction} className="form-card">
                <p className="hint">
                  Automatic triggers are off until you switch them on. A raid or a shout-out can
                  also bring many follows, so set the numbers above what your channel normally sees.
                </p>
                {(
                  [
                    ['autoFollows', 'Trip on a burst of follows'],
                    ['autoMessages', 'Trip on many accounts posting the same message'],
                    ['emoteOnly', 'While on: emote-only chat'],
                    ['subscriberOnly', 'While on: subscriber-only chat'],
                  ] as const
                ).map(([name, label]) => (
                  <div className="field" key={name}>
                    <label>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        name={name}
                        defaultChecked={Boolean(state.settings[name])}
                      />{' '}
                      {label}
                    </label>
                  </div>
                ))}
                {NUMBERS.map(([name, label, min, max]) => (
                  <div className="field" key={name}>
                    <label htmlFor={name}>{label}</label>
                    <input
                      id={name}
                      name={name}
                      type="number"
                      min={min}
                      max={max}
                      defaultValue={Number(state.settings[name])}
                    />
                  </div>
                ))}
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="followerOnlyMinutes">Follower-only (minutes)</label>
                    <input
                      id="followerOnlyMinutes"
                      name="followerOnlyMinutes"
                      type="number"
                      min={0}
                      defaultValue={String(state.settings.followerOnlyMinutes ?? '')}
                    />
                    <div className="hint">Empty leaves it as it is.</div>
                  </div>
                  <div className="field">
                    <label htmlFor="slowSeconds">Slow mode (seconds)</label>
                    <input
                      id="slowSeconds"
                      name="slowSeconds"
                      type="number"
                      min={3}
                      max={120}
                      defaultValue={String(state.settings.slowSeconds ?? '')}
                    />
                    <div className="hint">Empty leaves it as it is.</div>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="chatMessage">Message to chat when it starts</label>
                  <input
                    id="chatMessage"
                    name="chatMessage"
                    maxLength={450}
                    defaultValue={String(state.settings.chatMessage ?? '')}
                  />
                </div>
                <button type="submit" className="btn primary">
                  Save
                </button>
              </form>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
