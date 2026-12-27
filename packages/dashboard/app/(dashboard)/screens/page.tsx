import { ActionForm } from '@/components/ActionForm';
import { overlaysApi } from '@/lib/overlays';
import { clearCountdownAction, setCountdownAction } from '@/lib/stream-timer-actions';

export default async function ScreensPage() {
  let endsAt: string | null = null;
  let left = 0;
  let error: string | null = null;
  try {
    const state = await overlaysApi.get<{ endsAt: string | null; serverNow: string }>(
      '/overlays/countdown',
    );
    endsAt = state.endsAt;
    left = endsAt ? Date.parse(endsAt) - Date.parse(state.serverNow) : 0;
  } catch (err) {
    error = err instanceof Error ? err.message : 'overlays unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Stream screens</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Starting soon, BRB and ending screens with a countdown, your animated background, chat,
          latest events and rotating social links. Set the titles and links under{' '}
          <a href="/overlays">Overlays</a> and copy the <code>screens</code> browser source from
          there: add <code>?screen=brb</code> or <code>?screen=ending</code> for the other scenes.
          Mods can also use <code>!countdown 10m</code> and <code>!countdown off</code>.
        </p>
        <p className="page-intro">
          Chat comes from Twitch, YouTube, TikTok and Kick. YouTube reports no follows and TikTok no
          subs, so the latest events leave those out.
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
            <h2>Countdown</h2>
            <span className="meta">
              {left > 0 ? `${Math.ceil(left / 60_000)} min left` : 'not set'}
            </span>
          </div>
          <ActionForm action={setCountdownAction} className="form-card">
            <div className="field">
              <label htmlFor="countdown_duration">Time from now</label>
              <input id="countdown_duration" name="duration" required placeholder="10m" />
              <div className="hint">90s, 10m, 1h, or a number of minutes.</div>
            </div>
            <button type="submit" className="btn primary">
              Set countdown
            </button>
          </ActionForm>
          <ActionForm action={clearCountdownAction}>
            <button
              type="submit"
              className="btn secondary"
              style={{ marginTop: 12 }}
              disabled={!endsAt}
            >
              Clear countdown
            </button>
          </ActionForm>
        </div>
      </div>
    </>
  );
}
