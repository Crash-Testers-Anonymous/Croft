import { type AvatarSettings, OUTFITS } from '@streamtool/shared';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { type Block, Blocks } from '@/components/screen-games/Blocks';
import { Check, Num, PlatformNote } from '@/components/screen-games/Fields';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { overlayPublicUrl } from '@/lib/overlays';
import { saveAvatarSettings } from '@/lib/screen-games-actions';

interface State {
  settings: AvatarSettings;
  avatars: { id: number; platform: string; displayName: string; outfit: string }[];
  blocks: Block[];
}

export default async function AvatarsPage() {
  // Same gate as the Overlays page: the browser source URL below carries OVERLAYS_TOKEN.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let state: State | null = null;
  let error: string | null = null;
  try {
    state = await core.get<State>('/screen-games/avatars');
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }
  const s = state?.settings;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Stream Avatars</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Everyone who chats gets a character walking along the bottom of the screen.{' '}
          <code>!jump</code>, <code>!dance</code>, <code>!hug &lt;name&gt;</code> (viewers can opt
          out with <code>!hugs off</code>) and <code>!outfit</code> to buy and wear outfits with
          points. Browser source:{' '}
          <code className="mono">{overlayPublicUrl('/overlays/avatars')}</code>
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
                <h2>On screen now</h2>
                <span className="meta">
                  {state?.avatars.length ?? 0}/{s.maxOnScreen}
                </span>
              </div>
              <p className="hint">
                {state?.avatars.map((a) => `${a.displayName} (${a.platform})`).join(', ') ||
                  'Nobody yet.'}
              </p>
            </div>
            <div className="section">
              <div className="section-head">
                <h2>Settings</h2>
              </div>
              <ActionForm action={saveAvatarSettings} className="form-card">
                <div className="field-row">
                  <Check name="enabled" label="Avatars on" on={s.enabled} />
                  <Check name="hugs" label="Hugs allowed" on={s.hugs} />
                </div>
                <div className="field-row">
                  <Num name="maxOnScreen" label="Most on screen" value={s.maxOnScreen} />
                  <Num
                    name="idleMinutes"
                    label="Minutes without chatting before leaving"
                    value={s.idleMinutes}
                  />
                </div>
                <div className="field-row">
                  {OUTFITS.filter((o) => o.id !== 'default').map((o) => (
                    <Num
                      key={o.id}
                      name={`price_${o.id}`}
                      label={`${o.name} price`}
                      value={s.outfitPrices[o.id]}
                    />
                  ))}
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
