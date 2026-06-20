import { core } from '@/lib/core';

interface StepManifest {
  name: string;
  type: string;
  version: string;
  configSchema?: Record<string, unknown>;
}

export default async function PluginsPage() {
  let actionSteps: StepManifest[] = [];
  let error: string | null = null;
  try {
    actionSteps = await core.get<StepManifest[]>('/action-steps');
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the core service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / connections</div>
          <h1>Plugins</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          What&apos;s registered in core&apos;s action-step builder right now. Platform connections
          live on the Platforms page; third-party integrations (with real enable/disable) live on
          the Integrations page — this page is read-only status, not a second control surface for
          either.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Action step registry</h2>
            <span className="meta">
              what&apos;s available in the Actions step builder right now
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>version</th>
                  <th>has config schema</th>
                </tr>
              </thead>
              <tbody>
                {actionSteps.map((s) => (
                  <tr key={s.name}>
                    <td className="mono">{s.name}</td>
                    <td className="mono">{s.version}</td>
                    <td>{s.configSchema ? 'yes' : '—'}</td>
                  </tr>
                ))}
                {actionSteps.length === 0 && !error ? (
                  <tr>
                    <td colSpan={3} className="empty-note">
                      No action steps registered.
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
