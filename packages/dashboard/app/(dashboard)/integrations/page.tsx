import { schema } from '@streamtool/db';
import { ActionForm } from '@/components/ActionForm';
import { Toggle } from '@/components/Toggle';
import { toggleIntegration } from '@/lib/actions-shared';
import { db } from '@/lib/db';
import {
  createHttpPollInstance,
  createIntegration,
  createWsInstance,
  deleteHttpPollInstance,
  deleteIntegration,
  deleteWsInstance,
  saveIntegrationConfig,
  toggleHttpPollInstance,
  toggleWsInstance,
} from '@/lib/integrations-actions';

const SUGGESTED = [
  'streamelements',
  'pulsoid',
  'kofi',
  'patreon',
  'throne',
  'obs',
  'vtubestudio',
  'osc',
  'midi',
  'discord',
];

export default async function IntegrationsPage() {
  let integrations: (typeof schema.integrations.$inferSelect)[] = [];
  let wsInstances: (typeof schema.websocketClientInstances.$inferSelect)[] = [];
  let pollInstances: (typeof schema.httpPollInstances.$inferSelect)[] = [];
  let error: string | null = null;
  try {
    [integrations, wsInstances, pollInstances] = await Promise.all([
      db().select().from(schema.integrations),
      db().select().from(schema.websocketClientInstances),
      db().select().from(schema.httpPollInstances),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / connections</div>
          <h1>Integrations</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Third-party services and generic connectors. Each toggles independently — disabling one
          stops it without touching the others.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>Database unreachable.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Add an integration</h2>
            <span className="meta">{SUGGESTED.join(' · ')}</span>
          </div>
          <ActionForm
            action={createIntegration}
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}
          >
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="intName">Name</label>
              <input id="intName" name="name" list="suggested" required placeholder="discord" />
              <datalist id="suggested">
                {SUGGESTED.map((s) => (
                  <option value={s} key={s} />
                ))}
              </datalist>
            </div>
            <button type="submit" className="btn primary">
              Add
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Configured integrations</h2>
            <span className="meta">
              {integrations.filter((i) => i.enabled).length}/{integrations.length} enabled
            </span>
          </div>
          <div className="grid">
            {integrations.map((i) => (
              <details
                key={i.id}
                className={`card ${i.enabled ? '' : 'off'}`}
                style={{ cursor: 'pointer' }}
              >
                <summary style={{ listStyle: 'none' }}>
                  <div className="card-top">
                    <div className="card-id">
                      <div className="card-icon">
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                        >
                          <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />
                          <rect x="7" y="7" width="10" height="10" rx="2" />
                        </svg>
                      </div>
                      <div className="card-name">{i.name}</div>
                    </div>
                    <Toggle
                      id={i.id}
                      defaultOn={i.enabled}
                      action={toggleIntegration}
                      label={`Toggle ${i.name}`}
                    />
                  </div>
                </summary>
                <ActionForm
                  action={saveIntegrationConfig.bind(null, i.id)}
                  style={{ marginTop: 10 }}
                >
                  <div className="field">
                    <label htmlFor="f1_Config">Config (JSON)</label>
                    <textarea
                      id="f1_Config"
                      name="config"
                      rows={4}
                      className="mono"
                      defaultValue={JSON.stringify(i.config, null, 2)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="submit" className="btn">
                      Save config
                    </button>
                  </div>
                </ActionForm>
                <ActionForm action={deleteIntegration.bind(null, i.id)} style={{ marginTop: 8 }}>
                  <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
                    Remove
                  </button>
                </ActionForm>
              </details>
            ))}
            {integrations.length === 0 && !error ? (
              <div className="empty-note">No integrations yet — add one above.</div>
            ) : null}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Generic WebSocket clients</h2>
            <span className="meta">named instances, JSONPath-mapped to StreamEvents</span>
          </div>
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>url</th>
                  <th>status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {wsInstances.map((w) => (
                  <tr key={w.id}>
                    <td>{w.name}</td>
                    <td className="mono">{w.url}</td>
                    <td>
                      <Toggle
                        id={w.id}
                        defaultOn={w.enabled}
                        action={toggleWsInstance}
                        label={`Toggle ${w.name}`}
                      />
                    </td>
                    <td>
                      <ActionForm action={deleteWsInstance.bind(null, w.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {wsInstances.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="empty-note">
                      No WebSocket client instances yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <ActionForm
            action={createWsInstance}
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end', maxWidth: 640 }}
          >
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="f2_Name">Name</label>
              <input id="f2_Name" name="name" required placeholder="race-timer" />
            </div>
            <div className="field" style={{ flex: 2, marginBottom: 0 }}>
              <label htmlFor="f3_URL">URL</label>
              <input id="f3_URL" name="url" required placeholder="wss://example.com/socket" />
            </div>
            <button type="submit" className="btn primary">
              Add
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Generic HTTP poll</h2>
            <span className="meta">named instances, interval + JSONPath + diff strategy</span>
          </div>
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>url</th>
                  <th>interval</th>
                  <th>json path</th>
                  <th>status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pollInstances.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td className="mono">{p.url}</td>
                    <td className="mono">{p.pollIntervalMs}ms</td>
                    <td className="mono">{p.jsonPath}</td>
                    <td>
                      <Toggle
                        id={p.id}
                        defaultOn={p.enabled}
                        action={toggleHttpPollInstance}
                        label={`Toggle ${p.name}`}
                      />
                    </td>
                    <td>
                      <ActionForm action={deleteHttpPollInstance.bind(null, p.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {pollInstances.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      No HTTP poll instances yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <ActionForm
            action={createHttpPollInstance}
            className="form-card"
            style={{
              display: 'flex',
              gap: 10,
              alignItems: 'flex-end',
              flexWrap: 'wrap',
              maxWidth: 780,
            }}
          >
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f4_Name">Name</label>
              <input id="f4_Name" name="name" required placeholder="song-request queue" />
            </div>
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="f5_URL">URL</label>
              <input id="f5_URL" name="url" required placeholder="https://example.com/api/queue" />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f6_JSONPath">JSONPath</label>
              <input id="f6_JSONPath" name="jsonPath" required placeholder="$.items" />
            </div>
            <div className="field" style={{ marginBottom: 0, width: 120 }}>
              <label htmlFor="f7_Interval">Interval (ms)</label>
              <input id="f7_Interval" name="pollIntervalMs" type="number" defaultValue={30000} />
            </div>
            <button type="submit" className="btn primary">
              Add
            </button>
          </ActionForm>
        </div>
      </div>
    </>
  );
}
