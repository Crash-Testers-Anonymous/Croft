import { ActionForm } from '@/components/ActionForm';
import { overlaysApi } from '@/lib/overlays';
import { resetGoalAction } from '@/lib/stream-timer-actions';

interface Goal {
  kind: string;
  label: string;
  current: number;
  target: number;
  completed: boolean;
}

export default async function GoalsPage() {
  let goals: Goal[] = [];
  let error: string | null = null;
  try {
    goals = (await overlaysApi.get<{ goals: Goal[] }>('/overlays/goals/state')).goals;
  } catch (err) {
    error = err instanceof Error ? err.message : 'overlays unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Goals</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Follower, sub, bits and tip goals. Switch them on and set targets under{' '}
          <a href="/overlays">Overlays</a>, and copy the <code>goals</code> browser source from
          there. Followers come from Twitch, TikTok and Kick (YouTube reports none), subs from
          Twitch, YouTube, Kick, Ko-fi and Patreon (TikTok reports none), bits from Twitch only.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>overlays unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>goal</th>
                <th>progress</th>
                <th>reached</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {goals.map((g) => (
                <tr key={g.kind}>
                  <td>{g.label}</td>
                  <td className="mono">
                    {g.current} / {g.target}
                  </td>
                  <td>{g.completed ? 'yes' : 'no'}</td>
                  <td>
                    <ActionForm action={resetGoalAction.bind(null, g.kind)}>
                      <button type="submit" className="btn secondary">
                        Count from now
                      </button>
                    </ActionForm>
                  </td>
                </tr>
              ))}
              {goals.length === 0 ? (
                <tr>
                  <td colSpan={4} className="empty-note">
                    No goal is switched on.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
