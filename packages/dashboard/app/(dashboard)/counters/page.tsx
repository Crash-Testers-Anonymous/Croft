import { ActionForm } from '@/components/ActionForm';
import { core } from '@/lib/core';
import { adjustCounter, createCounter, deleteCounter, resetCounter } from '@/lib/counters-actions';

interface CounterRow {
  id: number;
  name: string;
  resetOnGameChange: boolean;
  value: number;
}

export default async function CountersPage() {
  let counters: CounterRow[] = [];
  let error: string | null = null;

  try {
    counters = await core.get<CounterRow[]>('/counters');
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Counters</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Track anything with a running number — deaths, wins, whatever. Wire{' '}
          <code>counter.increment</code>/<code>counter.decrement</code>/<code>counter.reset</code>{' '}
          action steps to a chat command on the Actions page to let chat (or you) move the number;
          add a <a href="/overlays">counter overlay</a> browser source with{' '}
          <code>?id=&lt;counter id&gt;</code> in its URL to show it on stream. A counter with "track
          separately per game" on keeps its own running total per Twitch category — switching to a
          game you haven't used this counter on yet starts that game at 0, but switching back to a
          game you've already counted on picks its total back up right where you left it; nothing is
          ever deleted (YouTube/TikTok have no game/category signal, so those always fall back to
          one running total regardless of this setting).
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>core unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>New counter</h2>
          </div>
          <ActionForm action={createCounter} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_Name">Name</label>
                <input id="f1_Name" name="name" required placeholder="Deaths" />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <label htmlFor="f2_Reset">
                  <input id="f2_Reset" name="resetOnGameChange" type="checkbox" /> Track separately
                  per game
                </label>
              </div>
            </div>
            <button type="submit" className="btn primary">
              Create
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Counters</h2>
            <span className="meta">{counters.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>value</th>
                  <th>scope</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {counters.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <b>{c.name}</b>
                    </td>
                    <td className="num mono">{c.value}</td>
                    <td className="mono">{c.resetOnGameChange ? 'per-game' : 'global'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <ActionForm action={adjustCounter.bind(null, c.id, 1)}>
                          <button type="submit" className="link-btn">
                            +1
                          </button>
                        </ActionForm>
                        <ActionForm action={adjustCounter.bind(null, c.id, -1)}>
                          <button type="submit" className="link-btn">
                            -1
                          </button>
                        </ActionForm>
                        <ActionForm action={resetCounter.bind(null, c.id)}>
                          <button type="submit" className="link-btn">
                            Reset
                          </button>
                        </ActionForm>
                        <ActionForm action={deleteCounter.bind(null, c.id)}>
                          <button
                            type="submit"
                            className="link-btn"
                            style={{ color: 'var(--danger)' }}
                          >
                            Remove
                          </button>
                        </ActionForm>
                      </div>
                    </td>
                  </tr>
                ))}
                {counters.length === 0 && !error ? (
                  <tr>
                    <td colSpan={4} className="empty-note">
                      No counters yet — create one above.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
