import { LocalTime } from '@/components/LocalTime';
import { TwitchToolNotices } from '@/components/TwitchToolNotices';
import { core } from '@/lib/core';
import { saveAdSettingsAction } from '@/lib/twitch-tools-actions';

export const dynamic = 'force-dynamic';

interface State {
  running: { endsAt: string } | null;
  last: { startedAt: string; durationSeconds: number; automatic: boolean } | null;
  nextAdAt: string | null;
  scheduleError: string | null;
  settings: {
    enabled: boolean;
    warnSeconds: number;
    warnMessage: string;
    startMessage: string;
    endMessage: string;
  };
  scope: boolean;
}

const TRIGGER =
  '{"kind":"and","children":[{"kind":"clause","clause":{"kind":"eventType","values":["ad.begin"]}}]}';

const MESSAGES = [
  ['warnMessage', 'Warning', '{seconds}'],
  ['startMessage', 'Ads started', '{duration}'],
  ['endMessage', 'Ads over', '{duration}'],
] as const;

export default async function AdBreaksPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error: problem } = await searchParams;
  let state: State | null = null;
  let unreachable: string | null = null;
  try {
    state = await core.get<State>('/ad-breaks');
  } catch (err) {
    unreachable = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Ad Breaks</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Warns chat before Twitch ads, counts them down on screen and says when they are over. Ads
          are a Twitch feature here: YouTube, TikTok and Kick do not tell Croft about their ads.
        </p>
        <TwitchToolNotices
          problem={problem}
          unreachable={unreachable}
          missing={state && !state.scope ? ['channel:read:ads'] : []}
        />
        {state?.scheduleError ? (
          <div className="callout danger">
            <div>Could not read the Twitch ad schedule: {state.scheduleError}</div>
          </div>
        ) : null}

        {state ? (
          <>
            <div className="section">
              <div className="section-head">
                <h2>Status</h2>
                <span className={`pill ${state.running ? 'live' : 'off'}`}>
                  {state.running ? 'ads running' : 'no ads'}
                </span>
              </div>
              <div className="form-card">
                <p>
                  Next scheduled ad:{' '}
                  {state.nextAdAt ? <LocalTime value={state.nextAdAt} time /> : 'none known'}
                </p>
                {state.last ? (
                  <p>
                    Last break: <LocalTime value={state.last.startedAt} time />,{' '}
                    {state.last.durationSeconds}s, {state.last.automatic ? 'automatic' : 'manual'}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Chat messages</h2>
              </div>
              <form action={saveAdSettingsAction} className="form-card">
                <div className="field">
                  <label htmlFor="enabled">
                    <input
                      id="enabled"
                      name="enabled"
                      type="checkbox"
                      style={{ width: 'auto' }}
                      defaultChecked={state.settings.enabled}
                    />{' '}
                    Post ad messages in Twitch chat
                  </label>
                </div>
                <div className="field">
                  <label htmlFor="warnSeconds">
                    Warn this many seconds before (0 = no warning)
                  </label>
                  <input
                    id="warnSeconds"
                    name="warnSeconds"
                    type="number"
                    min={0}
                    max={600}
                    defaultValue={state.settings.warnSeconds}
                  />
                </div>
                {MESSAGES.map(([name, label, placeholder]) => (
                  <div className="field" key={name}>
                    <label htmlFor={name}>{label}</label>
                    <input
                      id={name}
                      name={name}
                      maxLength={450}
                      defaultValue={state.settings[name]}
                    />
                    <div className="hint">
                      <code>{placeholder}</code> is replaced. Empty sends nothing.
                    </div>
                  </div>
                ))}
                <button type="submit" className="btn primary">
                  Save
                </button>
              </form>
            </div>
          </>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Overlay and actions</h2>
          </div>
          <p className="hint">
            Add <code className="mono">/overlays/ad-break</code> as a browser source. Its title,
            chime and on-screen warning are set on the Overlays page.
          </p>
          <p className="hint">
            To run an action when ads start (for example switching to a BRB scene), give it an event
            trigger with this condition. <code>ad.warning</code> and <code>ad.end</code> work the
            same way.
          </p>
          <code className="mono">{TRIGGER}</code>
        </div>
      </div>
    </>
  );
}
