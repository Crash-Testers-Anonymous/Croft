import type { DropSettings } from '@streamtool/shared';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { type Block, Blocks } from '@/components/screen-games/Blocks';
import { Check, Num, PlatformNote } from '@/components/screen-games/Fields';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { overlayPublicUrl } from '@/lib/overlays';
import { saveDropSettings } from '@/lib/screen-games-actions';

interface State {
  settings: DropSettings;
  best: { username: string; score: number; kind: string } | null;
  blocks: Block[];
}

export default async function DropPage() {
  // Same gate as the Overlays page: the browser source URL below carries OVERLAYS_TOKEN.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let state: State | null = null;
  let error: string | null = null;
  try {
    state = await core.get<State>('/screen-games/drop');
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }
  const s = state?.settings;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Drop Game</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          <code>!drop</code> parachutes the viewer's picture (or an emote typed after it) down to a
          target; the closer it lands, the more points. <code>!plinko</code> drops it through pegs.
          Browser source: <code className="mono">{overlayPublicUrl('/overlays/drop')}</code> (add{' '}
          <code>&amp;channel=&lt;login&gt;&amp;twitchUserId=&lt;id&gt;</code> for your channel's
          7TV/BTTV/FFZ emotes).
        </p>
        <PlatformNote />
        {error ? (
          <div className="callout danger">
            <div>
              <b>core unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        {s ? (
          <>
            <div className="section">
              <div className="section-head">
                <h2>Today's best</h2>
                <span className="meta">
                  {state?.best
                    ? `${state.best.username}: ${state.best.score} (${state.best.kind})`
                    : 'no drops yet'}
                </span>
              </div>
            </div>
            <div className="section">
              <div className="section-head">
                <h2>Settings</h2>
              </div>
              <ActionForm action={saveDropSettings} className="form-card">
                <div className="field-row">
                  <Check name="enabled" label="Game on" on={s.enabled} />
                  <Check name="parachute" label="!drop" on={s.parachute} />
                  <Check name="plinko" label="!plinko" on={s.plinko} />
                </div>
                <div className="field-row">
                  <Num name="entryCost" label="Entry price" value={s.entryCost} />
                  <Num
                    name="cooldownSeconds"
                    label="Seconds between drops per viewer"
                    value={s.cooldownSeconds}
                  />
                </div>
                <div className="field-row">
                  <Num name="maxPoints" label="Points for a bullseye" value={s.maxPoints} />
                  <Num
                    name="target"
                    label="Target position %"
                    value={Math.round(s.target * 100)}
                    hint="10 = far left, 90 = far right."
                  />
                </div>
                <div className="field-row">
                  <Num name="plinkoPoints" label="Plinko base points" value={s.plinkoPoints} />
                  <div className="field">
                    <label htmlFor="multipliers">Plinko slot multipliers</label>
                    <input
                      id="multipliers"
                      name="multipliers"
                      defaultValue={s.multipliers.join(', ')}
                    />
                    <div className="hint">An odd number of values, 3 to 13.</div>
                  </div>
                  <div className="field">
                    <label htmlFor="timezone">Time zone for "today"</label>
                    <input id="timezone" name="timezone" defaultValue={s.timezone} />
                  </div>
                </div>
                <button type="submit" className="btn primary">
                  Save
                </button>
              </ActionForm>
            </div>
            <Blocks blocks={state?.blocks ?? []} />
          </>
        ) : null}
      </div>
    </>
  );
}
