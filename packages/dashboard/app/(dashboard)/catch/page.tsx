import { BALLS, type CatchSettings } from '@streamtool/shared';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { type Block, Blocks } from '@/components/screen-games/Blocks';
import { Check, Num, PlatformNote } from '@/components/screen-games/Fields';
import { getCurrentUserRole } from '@/lib/authz';
import { core } from '@/lib/core';
import { overlayPublicUrl } from '@/lib/overlays';
import { saveCatchSettings, spawnNow } from '@/lib/screen-games-actions';

interface State {
  settings: CatchSettings;
  spawn: { name: string; expiresAt: string } | null;
  top: { platform: string; userId: string; username: string; species: number; total: number }[];
  blocks: Block[];
}

export default async function CatchPage() {
  // Same gate as the Overlays page: the browser source URL below carries OVERLAYS_TOKEN.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let state: State | null = null;
  let error: string | null = null;
  try {
    state = await core.get<State>('/screen-games/catch');
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }
  const s = state?.settings;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Catching Game</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          A wild Pokemon appears, chat types <code>!catch</code> (or <code>!catch great</code>,{' '}
          <code>!catch ultra</code>) and pays for the ball in points. <code>!pokedex</code> shows
          what a viewer has. Browser source:{' '}
          <code className="mono">{overlayPublicUrl('/overlays/catch')}</code>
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
                <h2>Now</h2>
                <span className="meta">
                  {state?.spawn ? `${state.spawn.name} is out` : 'nothing out'}
                </span>
              </div>
              <ActionForm action={spawnNow}>
                <button type="submit" className="btn primary" disabled={!s.enabled}>
                  Release one now
                </button>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Settings</h2>
              </div>
              <ActionForm action={saveCatchSettings} className="form-card">
                <div className="field-row">
                  <Check name="enabled" label="Game on" on={s.enabled} />
                  <Check name="autoSpawn" label="Appear by itself" on={s.autoSpawn} />
                  <Check name="onlyWhileLive" label="Only while live" on={s.onlyWhileLive} />
                </div>
                <div className="field-row">
                  <Num name="intervalMinutes" label="Minutes between" value={s.intervalMinutes} />
                  <Num name="durationSeconds" label="Seconds it stays" value={s.durationSeconds} />
                  <Num name="maxThrows" label="Throws per viewer" value={s.maxThrows} />
                  <Num
                    name="maxDexId"
                    label="Highest Pokedex number"
                    value={s.maxDexId}
                    hint="151 is the first generation."
                  />
                </div>
                {BALLS.map((b) => (
                  <div className="field-row" key={b.id}>
                    <Num
                      name={`${b.id}Cost`}
                      label={`${b.name} price`}
                      value={s.balls[b.id].cost}
                    />
                    <Num
                      name={`${b.id}Chance`}
                      label={`${b.name} chance %`}
                      value={Math.round(s.balls[b.id].rate * 100)}
                    />
                  </div>
                ))}
                <button type="submit" className="btn primary">
                  Save
                </button>
              </ActionForm>
            </div>

            <div className="section">
              <div className="section-head">
                <h2>Pokedex leaders</h2>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>viewer</th>
                      <th>platform</th>
                      <th>species</th>
                      <th>caught</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state?.top.map((v) => (
                      <tr key={`${v.platform}:${v.userId}`}>
                        <td>{v.username}</td>
                        <td className="mono">{v.platform}</td>
                        <td className="num mono">{v.species}</td>
                        <td className="num mono">{v.total}</td>
                      </tr>
                    ))}
                    {state?.top.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="empty-note">
                          Nothing caught yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
            <Blocks blocks={state?.blocks ?? []} />
          </>
        ) : null}
      </div>
    </>
  );
}
