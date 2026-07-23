import { ActionForm } from '@/components/ActionForm';
import { core } from '@/lib/core';
import { cancelRaffle, closeRaffle, createRaffle } from '@/lib/raffles-poll-actions';

interface RaffleEntry {
  id: number;
  platform: string;
  userId: string;
  username: string;
  displayName: string | null;
  weight: number;
  createdAt: string;
}

interface Raffle {
  id: number;
  name: string;
  status: string;
  winnerCount: number;
  subMultiplier: number;
  entryCost: number | null;
  durationSeconds: number | null;
  endsAt: string | null;
  startedAt: string;
  endedAt: string | null;
  winnerMessage: string | null;
  createdAt: string;
}

export default async function RafflesPage() {
  let openRaffle: Raffle | null = null;
  let entries: RaffleEntry[] = [];
  let error: string | null = null;

  try {
    const state = await core.get<{ raffle: Raffle | null; entries: RaffleEntry[] }>(
      '/raffles/open',
    );
    openRaffle = state.raffle;
    entries = state.entries;
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  const endsAt = openRaffle?.endsAt ? new Date(openRaffle.endsAt) : null;
  const now = Date.now();
  const autoCloseInSeconds =
    endsAt && endsAt.getTime() > now ? Math.max(0, Math.ceil((endsAt.getTime() - now) / 1000)) : 0;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Raffles</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Create a lottery viewers enter with <code>!enter</code>. Each viewer gets one entry; the
          configured subscriber/member multiplier improves their weight in the draw. Close the
          raffle to pick winners and push the result to the overlay.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>core unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        {openRaffle ? (
          <div className="section">
            <div className="section-head">
              <h2>Open raffle</h2>
              <span className="pill live">
                <span className="dot live" />
                {entries.length} entries
              </span>
            </div>
            <div className="form-card">
              <h3 style={{ marginTop: 0 }}>{openRaffle.name}</h3>
              <div className="hint">
                {openRaffle.winnerCount} winner
                {openRaffle.winnerCount === 1 ? '' : 's'} · sub/ member multiplier ×
                {openRaffle.subMultiplier.toFixed(1)}
                {openRaffle.entryCost !== null ? ` · entry cost ${openRaffle.entryCost} pts` : ''}
                {openRaffle.durationSeconds !== null && autoCloseInSeconds > 0
                  ? ` · auto-closes in ${formatDuration(autoCloseInSeconds)}`
                  : openRaffle.durationSeconds !== null
                    ? ' · auto-closing'
                    : ' · manual close only'}
              </div>

              <div className="table-wrap" style={{ marginTop: 16 }}>
                <table>
                  <thead>
                    <tr>
                      <th>viewer</th>
                      <th>platform</th>
                      <th>weight</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((e) => (
                      <tr key={e.id}>
                        <td>{e.displayName ?? e.username}</td>
                        <td className="mono">{e.platform}</td>
                        <td className="num mono">{e.weight.toFixed(1)}</td>
                      </tr>
                    ))}
                    {entries.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="empty-note">
                          No entries yet — chat can use <code>!enter</code>.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                <ActionForm action={closeRaffle}>
                  <button type="submit" className="btn primary">
                    Draw winner{openRaffle.winnerCount > 1 ? 's' : ''}
                  </button>
                </ActionForm>
                <ActionForm action={cancelRaffle}>
                  <button type="submit" className="btn secondary">
                    Cancel raffle
                  </button>
                </ActionForm>
              </div>
            </div>
          </div>
        ) : (
          <div className="section">
            <div className="section-head">
              <h2>New raffle</h2>
            </div>
            <ActionForm action={createRaffle} className="form-card">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f1_Name">Name / prize</label>
                  <input id="f1_Name" name="name" required placeholder="Steam key giveaway" />
                </div>
                <div className="field">
                  <label htmlFor="f2_Winners">Winners</label>
                  <input
                    id="f2_Winners"
                    name="winnerCount"
                    type="number"
                    min={1}
                    defaultValue={1}
                  />
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f3_Multiplier">Sub/member multiplier</label>
                  <input
                    id="f3_Multiplier"
                    name="subMultiplier"
                    type="number"
                    min={1}
                    step={0.5}
                    defaultValue={1}
                  />
                  <div className="hint">1 = no benefit. 2 = twice the ticket weight.</div>
                </div>
                <div className="field">
                  <label htmlFor="f4_Cost">Entry cost (points, optional)</label>
                  <input id="f4_Cost" name="entryCost" type="number" min={0} placeholder="free" />
                </div>
                <div className="field">
                  <label htmlFor="f5_Duration">Auto-close (seconds, optional)</label>
                  <input
                    id="f5_Duration"
                    name="durationSeconds"
                    type="number"
                    min={1}
                    placeholder="manual"
                  />
                </div>
              </div>
              <button type="submit" className="btn primary">
                Start raffle
              </button>
            </ActionForm>
          </div>
        )}

        <div className="section">
          <div className="section-head">
            <h2>Overlay URL</h2>
          </div>
          <p className="hint">Add this as a browser source in OBS for the live raffle bar.</p>
          <code className="mono">/overlays/raffle</code>
        </div>
      </div>
    </>
  );
}

function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}
