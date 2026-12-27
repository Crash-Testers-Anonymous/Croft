import { ActionForm } from '@/components/ActionForm';
import { overlaysApi } from '@/lib/overlays';
import { subathonControl } from '@/lib/stream-timer-actions';

interface Snapshot {
  status: 'idle' | 'running' | 'paused' | 'finished';
  remainingMs: number;
}

function clock(ms: number) {
  const total = Math.ceil(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

export default async function SubathonPage() {
  let state: Snapshot | null = null;
  let error: string | null = null;
  try {
    state = await overlaysApi.get<Snapshot>('/overlays/subathon/state');
  } catch (err) {
    error = err instanceof Error ? err.message : 'overlays unreachable';
  }
  const active = state?.status === 'running' || state?.status === 'paused';

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Subathon</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          A countdown that subs, gifted subs, bits, tips, superchats and TikTok gifts make longer.
          Set the amount per source and the maximum length under <a href="/overlays">Overlays</a>,
          and copy the <code>subathon</code> browser source from there. Mods can also use{' '}
          <code>!subathon start|pause|resume|add 5m|stop</code>.
        </p>
        <p className="page-intro">
          Twitch: subs, gifts and bits. YouTube: members, gifted memberships and superchats. TikTok:
          gifts only (it reports no subs). Kick: subs and gifted subs. Tips count from Ko-fi,
          PayPal, StreamElements, DonorDrive, Throne and TITS.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>overlays unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Clock</h2>
            <span className="meta">{state?.status ?? '—'}</span>
          </div>
          <div className="form-card">
            <div className="num mono" style={{ fontSize: 40 }}>
              {state ? clock(state.remainingMs) : '—'}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              <ActionForm action={subathonControl.bind(null, 'pause')}>
                <button
                  type="submit"
                  className="btn secondary"
                  disabled={state?.status !== 'running'}
                >
                  Pause
                </button>
              </ActionForm>
              <ActionForm action={subathonControl.bind(null, 'resume')}>
                <button
                  type="submit"
                  className="btn secondary"
                  disabled={state?.status !== 'paused'}
                >
                  Resume
                </button>
              </ActionForm>
              <ActionForm action={subathonControl.bind(null, 'stop')}>
                <button type="submit" className="btn secondary" disabled={state?.status === 'idle'}>
                  Stop and reset
                </button>
              </ActionForm>
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>{active ? 'Add or remove time' : 'Start'}</h2>
          </div>
          <ActionForm
            action={subathonControl.bind(null, active ? 'add' : 'start')}
            className="form-card"
          >
            <div className="field">
              <label htmlFor="subathon_duration">{active ? 'Time' : 'Starting time'}</label>
              <input
                id="subathon_duration"
                name="duration"
                required={active}
                placeholder={active ? '5m, or -5m to take away' : 'empty = the configured time'}
              />
              <div className="hint">90s, 5m, 1h30m, or a number of minutes.</div>
            </div>
            <button type="submit" className="btn primary">
              {active ? 'Add time' : 'Start subathon'}
            </button>
          </ActionForm>
        </div>
      </div>
    </>
  );
}
