import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { core } from '@/lib/core';
import {
  clearQueueAction,
  popNextAction,
  removeFromQueueAction,
  updateMaxSizeAction,
} from '@/lib/queue-actions';

interface QueueEntry {
  id: number;
  platform: string;
  userId: string;
  username: string;
  displayName: string | null;
  joinedAt: string;
}

interface QueueConfig {
  id: number;
  maxSize: number;
  updatedAt: string;
}

export default async function QueuePage() {
  let entries: QueueEntry[] = [];
  let config: QueueConfig | null = null;
  let error: string | null = null;

  try {
    const state = await core.get<{ entries: QueueEntry[]; config: QueueConfig }>('/queue');
    entries = state.entries;
    config = state.config;
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / community</div>
          <h1>Game Queue</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Viewers get in line to play with <code>!queue</code> or <code>!join</code>, and check
          their own spot with <code>!position</code>. The queue is persistent — it survives a
          restart/reconnect and does not clear when a new stream starts. Use <b>Clear queue</b>{' '}
          below when you want a fresh start.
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
            <h2>Current queue</h2>
            <span className="pill live">
              <span className="dot live" />
              {entries.length}/{config?.maxSize ?? '—'}
            </span>
          </div>
          <div className="form-card">
            <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              <ActionForm action={popNextAction}>
                <button type="submit" className="btn primary" disabled={entries.length === 0}>
                  Pop next
                </button>
              </ActionForm>
              <ActionForm action={clearQueueAction}>
                <button type="submit" className="btn secondary" disabled={entries.length === 0}>
                  Clear queue
                </button>
              </ActionForm>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>viewer</th>
                    <th>platform</th>
                    <th>joined</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e, i) => (
                    <tr key={e.id}>
                      <td className="num mono">{i + 1}</td>
                      <td>{e.displayName ?? e.username}</td>
                      <td className="mono">{e.platform}</td>
                      <td className="mono">
                        <LocalTime value={e.joinedAt} time />
                      </td>
                      <td>
                        <ActionForm action={removeFromQueueAction.bind(null, e.username)}>
                          <button type="submit" className="btn secondary">
                            Remove
                          </button>
                        </ActionForm>
                      </td>
                    </tr>
                  ))}
                  {entries.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="empty-note">
                        The queue is empty — chat can use <code>!join</code>.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Max queue size</h2>
          </div>
          <ActionForm action={updateMaxSizeAction} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_MaxSize">Max entries</label>
                <input
                  id="f1_MaxSize"
                  name="maxSize"
                  type="number"
                  min={1}
                  defaultValue={config?.maxSize ?? 20}
                />
                <div className="hint">
                  Further <code>!join</code> attempts once full get a "queue is full" reply.
                </div>
              </div>
            </div>
            <button type="submit" className="btn primary">
              Save
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Overlay URL</h2>
          </div>
          <p className="hint">Add this as a browser source in OBS for the "up next" overlay.</p>
          <code className="mono">/overlays/queue</code>
        </div>
      </div>
    </>
  );
}
