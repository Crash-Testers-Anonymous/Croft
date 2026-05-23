import { Toggle } from '@/components/Toggle';
import { togglePlugin } from '@/lib/actions-shared';
import { core } from '@/lib/core';

interface PluginRow {
  id: number;
  name: string;
  type: 'platform' | 'integration' | 'action-step' | 'feature';
  enabled: boolean;
  config: Record<string, unknown>;
}
interface StepManifest {
  name: string;
  type: string;
  version: string;
  configSchema?: Record<string, unknown>;
}

export default async function PluginsPage() {
  let plugins: PluginRow[] = [];
  let actionSteps: StepManifest[] = [];
  let error: string | null = null;
  try {
    [plugins, actionSteps] = await Promise.all([
      core.get<PluginRow[]>('/plugins'),
      core.get<StepManifest[]>('/action-steps'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the core service.';
  }

  const byType = plugins.reduce<Record<string, PluginRow[]>>((acc, p) => {
    if (!acc[p.type]) acc[p.type] = [];
    acc[p.type].push(p);
    return acc;
  }, {});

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
          Every platform connector, integration, action step, and feature registers itself here —
          enable or disable any of them without touching code.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        {(['platform', 'integration', 'action-step', 'feature'] as const).map((type) => (
          <div className="section" key={type}>
            <div className="section-head">
              <h2>{type}</h2>
              <span className="meta">{byType[type]?.length ?? 0} registered</span>
            </div>
            <div className="grid">
              {byType[type]?.map((p) => (
                <div className={`card ${p.enabled ? '' : 'off'}`} key={p.id}>
                  <div className="card-top">
                    <div className="card-id">
                      <div className="card-name">{p.name}</div>
                    </div>
                    <Toggle
                      id={p.id}
                      defaultOn={p.enabled}
                      action={togglePlugin}
                      label={`Toggle ${p.name}`}
                    />
                  </div>
                </div>
              )) ?? null}
              {!byType[type]?.length ? (
                <div className="empty-note">Nothing registered yet.</div>
              ) : null}
            </div>
          </div>
        ))}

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
                  <th>type</th>
                  <th>version</th>
                  <th>has config schema</th>
                </tr>
              </thead>
              <tbody>
                {actionSteps.map((s) => (
                  <tr key={s.type}>
                    <td className="mono">{s.type}</td>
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
