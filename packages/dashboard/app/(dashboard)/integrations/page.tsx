import { schema } from '@streamtool/db';
import { ActionForm } from '@/components/ActionForm';
import { ResultForm } from '@/components/ResultForm';
import { Toggle } from '@/components/Toggle';
import { db } from '@/lib/db';
import { newHeartRateCode, removeHeartRateApp } from '@/lib/heart-rate-actions';
import {
  createDonorDriveInstance,
  createHttpPollInstance,
  createWsInstance,
  deleteDonorDriveInstance,
  deleteHttpPollInstance,
  deleteWsInstance,
  saveIntegrationCard,
  toggleDonorDriveInstance,
  toggleHttpPollInstance,
  toggleWsInstance,
} from '@/lib/integrations-actions';
import { INTEGRATION_TYPES } from '@/lib/integrations-schema';
import { fetchIntegrationStatuses } from '@/lib/integrations-status';

export default async function IntegrationsPage() {
  let integrations: (typeof schema.integrations.$inferSelect)[] = [];
  let wsInstances: (typeof schema.websocketClientInstances.$inferSelect)[] = [];
  let pollInstances: (typeof schema.httpPollInstances.$inferSelect)[] = [];
  let donorDriveInstances: (typeof schema.donorDriveInstances.$inferSelect)[] = [];
  let error: string | null = null;
  try {
    [integrations, wsInstances, pollInstances, donorDriveInstances] = await Promise.all([
      db().select().from(schema.integrations),
      db().select().from(schema.websocketClientInstances),
      db().select().from(schema.httpPollInstances),
      db().select().from(schema.donorDriveInstances),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }
  const liveStatus = await fetchIntegrationStatuses();
  const heartOn = integrations.some((i) => i.name === 'heartrate' && i.enabled);
  const heartLive = liveStatus.get('heartrate')?.connected;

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
            <h2>Integrations</h2>
            <span className="meta">
              {integrations.filter((i) => i.enabled).length}/{INTEGRATION_TYPES.length} enabled
            </span>
          </div>
          <div className="grid">
            {INTEGRATION_TYPES.map((t) => {
              const existing = integrations.find((i) => i.name === t.name);
              const config = (existing?.config ?? {}) as Record<string, unknown>;
              const live = liveStatus.get(t.name);
              return (
                <div key={t.name} className={`card ${existing?.enabled ? '' : 'off'}`}>
                  <ActionForm action={saveIntegrationCard.bind(null, t.name)}>
                    <div className="card-top">
                      <label
                        className="card-id"
                        style={{ cursor: 'pointer' }}
                        htmlFor={`enabled_${t.name}`}
                      >
                        <input
                          type="checkbox"
                          className="checkbox-toggle"
                          id={`enabled_${t.name}`}
                          name="enabled"
                          defaultChecked={existing?.enabled ?? false}
                        />
                        <div className="card-name">{t.label}</div>
                      </label>
                      {existing?.enabled && live ? (
                        <span className={`pill ${live.connected ? 'live' : 'off'}`}>
                          {live.connected ? <span className="dot live" /> : null}
                          {live.connected ? 'connected' : 'not connected'}
                        </span>
                      ) : null}
                    </div>
                    {existing?.enabled &&
                    live?.lastError &&
                    (!live.connected || t.name === 'discord') ? (
                      <p className="hint" style={{ margin: '4px 0 10px', color: 'var(--danger)' }}>
                        {live.lastError}
                      </p>
                    ) : null}
                    {t.hint ? (
                      <p className="hint" style={{ margin: '4px 0 10px' }}>
                        {t.hint}
                      </p>
                    ) : null}
                    {t.helpUrl ? (
                      <a
                        href={t.helpUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="hint"
                        style={{ display: 'block', margin: '4px 0 10px', color: 'var(--accent)' }}
                      >
                        {t.helpLabel ?? 'Where to get this'} →
                      </a>
                    ) : null}
                    {t.fields.map((f) => {
                      const fieldId = `${t.name}_${f.key}`;
                      const currentValue = config[f.key];
                      return (
                        <div className="field" key={f.key}>
                          {f.type === 'checkbox' ? (
                            <label
                              htmlFor={fieldId}
                              style={{ display: 'flex', alignItems: 'center', gap: 7 }}
                            >
                              <input
                                type="checkbox"
                                className="checkbox-toggle"
                                id={fieldId}
                                name={f.key}
                                defaultChecked={currentValue === true}
                              />
                              {f.label}
                            </label>
                          ) : (
                            <label htmlFor={fieldId}>{f.label}</label>
                          )}
                          {f.type === 'checkbox' ? null : f.type === 'json' ? (
                            <textarea
                              id={fieldId}
                              name={f.key}
                              rows={2}
                              className="mono"
                              placeholder={f.placeholder}
                              defaultValue={
                                f.secretArrayField
                                  ? '' // never round-trip an array containing an encrypted field back into the form
                                  : Array.isArray(currentValue)
                                    ? JSON.stringify(currentValue)
                                    : ''
                              }
                            />
                          ) : (
                            <input
                              id={fieldId}
                              name={f.key}
                              type={f.type === 'password' ? 'password' : f.type}
                              placeholder={f.secret && currentValue ? '(unchanged)' : f.placeholder}
                              defaultValue={
                                f.secret || currentValue === undefined ? '' : String(currentValue)
                              }
                            />
                          )}
                        </div>
                      );
                    })}
                    <button type="submit" className="btn" style={{ marginTop: 4 }}>
                      Save
                    </button>
                  </ActionForm>
                </div>
              );
            })}
          </div>
        </div>

        <div className="section" id="heart-rate">
          <div className="section-head">
            <h2>Heart rate</h2>
            <span className="meta">
              {heartOn ? (heartLive ? 'receiving' : 'waiting for the app') : 'off'}
            </span>
          </div>
          <div className="form-card" style={{ maxWidth: 640 }}>
            <p className="hint" style={{ margin: '0 0 12px' }}>
              The{' '}
              <a
                href="https://github.com/Crash-Testers-Anonymous/croft-heart"
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--accent)' }}
              >
                Croft Heart app
              </a>{' '}
              reads a Bluetooth heart rate sensor on your computer and sends it here for the
              heart-rate overlay. No Pulsoid needed.
            </p>
            <ResultForm action={newHeartRateCode}>
              <button type="submit" className="btn primary">
                {heartOn ? 'New code, the old one stops working' : 'Make a connect code'}
              </button>
            </ResultForm>
            {heartOn ? (
              <ResultForm action={removeHeartRateApp}>
                <button type="submit" className="link-btn" style={{ marginTop: 10 }}>
                  Disconnect the app
                </button>
              </ResultForm>
            ) : null}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>DonorDrive fundraisers</h2>
            <span className="meta">
              named drives (Extra Life, St Jude PLAY Live, etc.) — add as many as you're running
            </span>
          </div>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            No secret needed, campaign donation data is public. Find domain and participant ID on
            each fundraising page's URL. See the{' '}
            <a
              href="https://github.com/DonorDrive/PublicAPI"
              target="_blank"
              rel="noreferrer"
              style={{ color: 'var(--accent)' }}
            >
              DonorDrive Public API docs
            </a>
            .
          </p>
          <div className="table-wrap" style={{ marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>domain</th>
                  <th>participant id</th>
                  <th>interval</th>
                  <th>status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {donorDriveInstances.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}</td>
                    <td className="mono">{d.domain}</td>
                    <td className="mono">{d.participantId}</td>
                    <td className="mono">{d.pollIntervalMs}ms</td>
                    <td>
                      <Toggle
                        id={d.id}
                        defaultOn={d.enabled}
                        action={toggleDonorDriveInstance}
                        label={`Toggle ${d.name}`}
                      />
                    </td>
                    <td>
                      <ActionForm action={deleteDonorDriveInstance.bind(null, d.id)}>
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
                {donorDriveInstances.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      No DonorDrive fundraisers yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <ActionForm
            action={createDonorDriveInstance}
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
              <label htmlFor="f1_DDName">Name</label>
              <input id="f1_DDName" name="name" required placeholder="extra-life" />
            </div>
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="f1_DDDomain">Domain</label>
              <input
                id="f1_DDDomain"
                name="domain"
                required
                placeholder="testdrive.donordrive.com"
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f1_DDParticipant">Participant ID</label>
              <input id="f1_DDParticipant" name="participantId" required placeholder="19265" />
            </div>
            <div className="field" style={{ marginBottom: 0, width: 120 }}>
              <label htmlFor="f1_DDInterval">Interval (ms)</label>
              <input id="f1_DDInterval" name="pollIntervalMs" type="number" defaultValue={30000} />
            </div>
            <button type="submit" className="btn primary">
              Add
            </button>
          </ActionForm>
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
