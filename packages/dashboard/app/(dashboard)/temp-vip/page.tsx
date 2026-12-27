import { LocalTime } from '@/components/LocalTime';
import { TwitchToolNotices } from '@/components/TwitchToolNotices';
import { core } from '@/lib/core';
import {
  extendVipAction,
  removeVipAction,
  saveVipSettingsAction,
} from '@/lib/twitch-tools-actions';

export const dynamic = 'force-dynamic';

interface Vip {
  id: number;
  username: string;
  status: 'pending' | 'active' | 'removed' | 'revoked';
  expiresAt: string;
  lastError: string | null;
}

interface State {
  open: Vip[];
  recent: Vip[];
  settings: {
    enabled: boolean;
    slots: number;
    defaultMinutes: number;
    stacking: boolean;
    maxMinutes: number;
    rewardTitle: string;
  };
  scope: boolean;
}

const NUMBERS = [
  ['slots', 'Slots (temporary VIPs at once)', 100],
  ['defaultMinutes', 'Minutes per reward', 525600],
  ['maxMinutes', 'Longest total (minutes)', 525600],
] as const;

export default async function TempVipPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error: problem } = await searchParams;
  let state: State | null = null;
  let unreachable: string | null = null;
  try {
    state = await core.get<State>('/temp-vips');
  } catch (err) {
    unreachable = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Temporary VIP</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          VIP for a set time, taken away again by Croft, also after a restart. Croft never removes a
          VIP it did not give. Viewers check with <code>!checkvip</code> once you switch it on under
          Actions. VIP is a Twitch feature; redemptions on other platforms are refused and refunded.
        </p>
        <TwitchToolNotices
          problem={problem}
          unreachable={unreachable}
          missing={state && !state.scope ? ['channel:manage:vips'] : []}
        />

        {state ? (
          <>
            <div className="section">
              <div className="section-head">
                <h2>Current</h2>
                <span className="pill off">
                  {state.open.length}/{state.settings.slots} slots
                </span>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>viewer</th>
                      <th>until</th>
                      <th>problem</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {state.open.map((v) => (
                      <tr key={v.id}>
                        <td>
                          {v.username}
                          {v.status === 'pending' ? ' (waiting for Twitch)' : ''}
                        </td>
                        <td className="mono">
                          <LocalTime value={v.expiresAt} />
                        </td>
                        <td>{v.lastError ?? ''}</td>
                        <td>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <form action={extendVipAction.bind(null, v.id)}>
                              <input
                                name="minutes"
                                type="number"
                                min={1}
                                defaultValue={60}
                                aria-label={`Minutes to add for ${v.username}`}
                                style={{ width: 90 }}
                              />{' '}
                              <button type="submit" className="btn secondary">
                                Extend
                              </button>
                            </form>
                            <form action={removeVipAction.bind(null, v.id)}>
                              <button type="submit" className="btn danger">
                                Remove now
                              </button>
                            </form>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {state.open.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="empty-note">
                          No temporary VIPs.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              {state.recent.length ? (
                <p className="hint">
                  Ended recently: {state.recent.map((v) => v.username).join(', ')}
                </p>
              ) : null}
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Settings</h2>
              </div>
              <form action={saveVipSettingsAction} className="form-card">
                <div className="field">
                  <label>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      name="enabled"
                      defaultChecked={state.settings.enabled}
                    />{' '}
                    Temporary VIP is on
                  </label>
                </div>
                <div className="field">
                  <label>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      name="stacking"
                      defaultChecked={state.settings.stacking}
                    />{' '}
                    Redeeming again adds time
                  </label>
                </div>
                {NUMBERS.map(([name, label, max]) => (
                  <div className="field" key={name}>
                    <label htmlFor={name}>{label}</label>
                    <input
                      id={name}
                      name={name}
                      type="number"
                      min={1}
                      max={max}
                      defaultValue={state.settings[name]}
                    />
                  </div>
                ))}
                <div className="field">
                  <label htmlFor="rewardTitle">Twitch channel point reward title</label>
                  <input
                    id="rewardTitle"
                    name="rewardTitle"
                    maxLength={45}
                    defaultValue={state.settings.rewardTitle}
                  />
                  <div className="hint">
                    Twitch only lets Croft refund rewards Croft created; for others chat is told a
                    mod should refund. For a Rewards Store item instead, link it to an action with
                    the step <code>vip.grant</code> (points are refunded if VIP cannot be given).
                  </div>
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
