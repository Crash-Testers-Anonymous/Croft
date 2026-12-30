import { ActionForm } from '@/components/ActionForm';
import { clearCanvasAction, playToyAction, setCanvasOpenAction } from '@/lib/chat-feature-actions';
import { overlaysApi } from '@/lib/overlays';

const TOYS = [
  ['tomatoes', 'Throw tomatoes'],
  ['roses', 'Throw roses'],
  ['bad-connection', 'Fake bad connection'],
  ['barrel-roll', 'Barrel roll'],
  ['game-boy', 'Handheld camera'],
  ['wasted', '"Wasted" screen'],
];

export default async function ToysPage() {
  let open = false;
  let error: string | null = null;
  try {
    const settings =
      await overlaysApi.get<{ overlay: string; values: Record<string, unknown> }[]>(
        '/overlays/settings',
      );
    open = settings.find((s) => s.overlay === 'pixel-canvas')?.values.open === true;
  } catch (err) {
    error = err instanceof Error ? err.message : 'overlays unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Screen Toys</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Short effects for rewards. Add <code>/overlays/screen-toys</code> as a full-screen browser
          source, then make an action whose trigger is your reward and whose step is{' '}
          <code>toy.play</code>.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>Could not load.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Test them</h2>
          </div>
          <div className="form-card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {TOYS.map(([toy, label]) => (
              <ActionForm key={toy} action={playToyAction.bind(null, toy)}>
                <button type="submit" className="btn secondary">
                  {label}
                </button>
              </ActionForm>
            ))}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Step settings</h2>
          </div>
          <div className="form-card">
            <p>
              <code>{'{"toy":"tomatoes","count":20,"seconds":6}'}</code>
            </p>
            <p>
              <code>{'{"toy":"wasted","title":"GAME OVER"}'}</code>
            </p>
            <p>
              <code>{'{"toy":"barrel-roll","sceneName":"Live","sourceName":"Game"}'}</code> also
              turns that OBS source; without a scene name it turns everywhere.{' '}
              <code>{'{"toy":"game-boy","sourceName":"Camera"}'}</code> puts that camera on the
              handheld screen.
            </p>
            <p className="hint">
              Both need the OBS integration connected; without it you still get the on-screen
              graphic. Test buttons never touch OBS. Channel point rewards exist on Twitch only: for
              YouTube, TikTok and Kick use a Rewards Store item or a chat command.
            </p>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Pixel canvas</h2>
            <span className="pill">{open ? 'open' : 'closed'}</span>
          </div>
          <div className="form-card">
            <p>
              Viewers paint with <code>!pixel &lt;column&gt; &lt;row&gt; &lt;colour&gt;</code>, or a
              reward with text input whose step is <code>pixel.paint</code>. The picture survives a
              restart. Opening the canvas switches <code>!pixel</code> on (an own command of that
              name is left alone: give it the step <code>pixel.paint</code>). Mods clear it with{' '}
              <code>!pixel clear</code>. Browser source: <code>/overlays/pixel-canvas</code>.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionForm action={setCanvasOpenAction.bind(null, !open)}>
                <button type="submit" className="btn primary">
                  {open ? 'Close canvas' : 'Open canvas'}
                </button>
              </ActionForm>
              <ActionForm action={clearCanvasAction}>
                <button type="submit" className="btn secondary">
                  Clear canvas
                </button>
              </ActionForm>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
