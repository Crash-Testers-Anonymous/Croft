import { AutoRefresh } from '@/components/AutoRefresh';
import { LocalTime } from '@/components/LocalTime';
import { TwitchToolNotices } from '@/components/TwitchToolNotices';
import { core } from '@/lib/core';
import {
  removeAllAction,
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
    reason: 'follow' | 'chat' | 'flood';
    removedAt: string | null;
    error: string | null;
  }[];
  settings: Record<string, number | boolean | string | null>;
  scopes: { shield: boolean; chat: boolean };
}

const WHY = { follow: 'followed', chat: 'first message', flood: 'repeated message' };

const NUMBERS = [
  ['followThreshold', 'Follows that trip it', 3, 500],
  ['followWindowSeconds', '...within seconds', 10, 600],
  ['messageThreshold', 'Accounts posting the same message', 3, 100],
  ['messageWindowSeconds', '...within seconds', 5, 300],
  ['messageMinLength', 'Ignore messages shorter than (letters)', 4, 200],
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
          For hate raids and follow bots. One press switches on Twitch Shield Mode, mutes alerts and
          TTS and lists who just arrived. Undo puts alerts, TTS, Shield Mode and your chat settings
          back as they were. Moderators can type <code>!panic</code> and <code>!panic off</code>.
          Shield Mode and chat settings exist on Twitch only; on YouTube, TikTok and Kick use their
          own tools. Accounts can be removed on Twitch and YouTube.
        </p>
        <TwitchToolNotices problem={problem} unreachable={unreachable} missing={missing} />
        {state?.active ? <AutoRefresh seconds={5} /> : null}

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
                  Removing bans the account. Real newcomers can be in this list, so read it first.
                </p>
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
                                aria-label={`Select ${a.username}`}
                              />
                            )}
                          </td>
                          <td>{a.username}</td>
                          <td className="mono">{a.platform}</td>
                          <td>{WHY[a.reason]}</td>
                          <td>{a.removedAt ? 'removed' : (a.error ?? '')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <form id="remove-form" action={removeSelectedAction}>
                  <button type="submit" className="btn secondary" disabled={!left.length}>
                    Remove ticked
                  </button>
                </form>
                <form action={removeAllAction}>
                  <label>
                    <input type="checkbox" required /> I have read the list
                  </label>{' '}
                  <button type="submit" className="btn danger" disabled={!left.length}>
                    Remove all {left.length}
                  </button>
                </form>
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
