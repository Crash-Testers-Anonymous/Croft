import { schema } from '@streamtool/db';
import { DEFAULT_THEME, type Theme, wheelColors } from '@streamtool/shared/theme';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { db } from '@/lib/db';
import { createWheelReward, deleteWheel, spinWheelNow, type WheelInput } from '@/lib/games-actions';
import { overlayPublicUrl } from '@/lib/overlays';
import { WheelEditor } from './WheelEditor';

export default async function WheelPage() {
  // The overlay address carries the overlays token: same gate as /overlays.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');
  const colors = wheelColors(await core.get<Theme>('/theme').catch(() => DEFAULT_THEME));

  let wheels: (WheelInput & { id: number })[] = [];
  let actions: { id: number; name: string }[] = [];
  let winners: {
    roundId: number;
    wheel: string;
    platform: string;
    userId: string;
    displayName: string;
    wonAt: string;
  }[] = [];
  let enabled = false;
  let error: string | null = null;
  try {
    const [list, rows, games, won] = await Promise.all([
      core.get<typeof wheels>('/wheels'),
      db().select({ id: schema.actions.id, name: schema.actions.name }).from(schema.actions),
      core.get<{ settings: { wheel: { enabled: boolean } } }>('/games'),
      core.get<typeof winners>('/wheels/winners'),
    ]);
    winners = won;
    wheels = list;
    actions = rows;
    enabled = games.settings.wheel.enabled;
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Prize wheel</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Spin with <code>!spin</code> (mods, optionally <code>!spin name</code>), the button here,
          a Rewards Store item linked to an action with the &quot;wheel.spin&quot; step, or a Twitch
          channel-point reward. Browser source: <code>{overlayPublicUrl('/overlays/wheel')}</code>
        </p>
        {!enabled && !error ? (
          <div className="callout">
            <div>
              The wheel is switched off. Turn it on under <a href="/games">Points games</a>.
            </div>
          </div>
        ) : null}
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        {winners.length ? (
          <div className="section">
            <div className="section-head">
              <h2>Raffle winners</h2>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Winner</th>
                  <th>Platform</th>
                  <th>ID</th>
                  <th>Wheel</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {winners.map((w) => (
                  <tr key={w.roundId}>
                    <td>{w.displayName}</td>
                    <td>{w.platform}</td>
                    <td className="mono">{w.userId}</td>
                    <td>{w.wheel}</td>
                    <td>{new Date(w.wonAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {wheels.map((wheel) => (
          <div className="section" key={wheel.id}>
            <div className="section-head">
              <h2>{wheel.name}</h2>
              <ActionForm action={spinWheelNow.bind(null, wheel.id)}>
                <button type="submit" className="btn primary" disabled={!enabled}>
                  Spin now
                </button>
              </ActionForm>
            </div>
            <WheelEditor id={wheel.id} wheel={wheel} actions={actions} colors={colors} />
            <ActionForm action={createWheelReward.bind(null, wheel.name)} className="form-card">
              <div className="field">
                <label htmlFor={`reward-${wheel.id}`}>
                  Spin when this Twitch channel-point reward is redeemed
                </label>
                <input id={`reward-${wheel.id}`} name="reward" required maxLength={45} />
              </div>
              <button type="submit" className="btn secondary">
                Create the trigger
              </button>
            </ActionForm>
            <ActionForm action={deleteWheel.bind(null, wheel.id)}>
              <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
                delete this wheel
              </button>
            </ActionForm>
          </div>
        ))}

        <div className="section">
          <div className="section-head">
            <h2>New wheel</h2>
          </div>
          <WheelEditor id={null} wheel={null} actions={actions} colors={colors} />
        </div>
      </div>
    </>
  );
}
