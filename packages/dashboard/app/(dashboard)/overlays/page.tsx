import { ActionForm } from '@/components/ActionForm';
import { overlayPublicUrl, overlaysApi } from '@/lib/overlays';
import { resetTipCup, saveTipCupConfig } from '@/lib/overlays-actions';
import { TestFireOverlay } from './TestFireOverlay';

interface OverlayEntry {
  name: string;
  type: 'builtin' | 'user';
  url: string;
  eventTypes: string[] | '*';
}
interface TipCupConfig {
  resetPeriod: string;
  timezone: string;
  goalUnits: number;
  unitLabel: string;
  conversionRates: Record<string, number>;
}
interface TipCupTotal {
  total: number;
  goal: number;
  unitLabel: string;
  periodKey: string;
}

export default async function OverlaysPage() {
  let overlays: OverlayEntry[] = [];
  let tipCupConfig: TipCupConfig | null = null;
  let tipCupTotal: TipCupTotal | null = null;
  let error: string | null = null;

  try {
    [overlays, tipCupConfig, tipCupTotal] = await Promise.all([
      overlaysApi.get<OverlayEntry[]>('/overlays'),
      overlaysApi.get<TipCupConfig>('/overlays/tip-cup/config'),
      overlaysApi.get<TipCupTotal>('/overlays/tip-cup/total'),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the overlays service.';
  }

  const pct =
    tipCupTotal && tipCupTotal.goal > 0
      ? Math.min(100, (tipCupTotal.total / tipCupTotal.goal) * 100)
      : 0;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Overlays</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Copy a URL into OBS as a Browser Source, or test-fire an alert without waiting for the
          real event.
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
            <h2>Available overlays</h2>
            <span className="meta">{overlays.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>type</th>
                  <th>browser source url</th>
                  <th>events</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {overlays.map((o) => (
                  <tr key={o.name}>
                    <td>{o.name}</td>
                    <td className="mono">{o.type}</td>
                    <td className="mono">{overlayPublicUrl(o.url)}</td>
                    <td className="mono">
                      {o.eventTypes === '*' ? 'any' : o.eventTypes.join(', ')}
                    </td>
                    <td>
                      <a
                        className="link-btn"
                        href={overlayPublicUrl(o.url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Preview
                      </a>
                    </td>
                    <td>
                      <TestFireOverlay name={o.name} />
                    </td>
                  </tr>
                ))}
                {overlays.length === 0 && !error ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      No overlays found.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Tip-cup / support meter</h2>
          </div>
          {tipCupTotal ? (
            <div className="flowcard" style={{ marginBottom: 14 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                  fontSize: 13,
                }}
              >
                <span>
                  {tipCupTotal.unitLabel}
                  {tipCupTotal.total.toLocaleString()} raised
                </span>
                <span className="mono" style={{ color: 'var(--text-faint)' }}>
                  goal {tipCupTotal.unitLabel}
                  {tipCupTotal.goal.toLocaleString()}
                </span>
              </div>
              <div className="meter">
                <i style={{ width: `${pct}%` }} />
              </div>
              <ActionForm action={resetTipCup} style={{ marginTop: 10 }}>
                <button type="submit" className="btn danger">
                  Manual reset
                </button>
              </ActionForm>
            </div>
          ) : null}
          {tipCupConfig ? (
            <ActionForm action={saveTipCupConfig} className="form-card">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f1_Reset">Reset period</label>
                  <select id="f1_Reset" name="resetPeriod" defaultValue={tipCupConfig.resetPeriod}>
                    <option value="session">session</option>
                    <option value="daily">daily</option>
                    <option value="monthly">monthly</option>
                    <option value="all-time">all-time</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="f2_Timezone">Timezone (IANA)</label>
                  <input
                    id="f2_Timezone"
                    name="timezone"
                    defaultValue={tipCupConfig.timezone}
                    placeholder="America/Los_Angeles"
                  />
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="f3_Goal">Goal</label>
                  <input
                    id="f3_Goal"
                    name="goalUnits"
                    type="number"
                    min={1}
                    defaultValue={tipCupConfig.goalUnits}
                  />
                </div>
                <div className="field">
                  <label htmlFor="f4_Unit">Unit label</label>
                  <input
                    id="f4_Unit"
                    name="unitLabel"
                    defaultValue={tipCupConfig.unitLabel}
                    placeholder="$"
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="f5_Per">Per-source conversion rates (JSON)</label>
                <textarea
                  id="f5_Per"
                  name="conversionRates"
                  rows={3}
                  className="mono"
                  defaultValue={JSON.stringify(tipCupConfig.conversionRates, null, 2)}
                />
                <div className="hint">
                  e.g. {'{"bits": 0.01, "superchat": 1}'} — units converted to unitLabel before
                  adding to the total
                </div>
              </div>
              <button type="submit" className="btn primary">
                Save
              </button>
            </ActionForm>
          ) : null}
        </div>
      </div>
    </>
  );
}
