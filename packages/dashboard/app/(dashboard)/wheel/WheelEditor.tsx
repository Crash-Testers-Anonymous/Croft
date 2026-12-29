'use client';

import { MAX_WHEEL_ENTRIES, MAX_WHEEL_LABEL, type WheelEntry } from '@streamtool/shared/games';
import { useState, useTransition } from 'react';
import { saveWheel, type WheelInput } from '@/lib/games-actions';

type Row = WheelEntry & { key: number };

const blank = (i: number, colors: string[]): Row => ({
  key: i,
  label: '',
  weight: 1,
  color: colors[i % colors.length],
  actionId: null,
});

export function WheelEditor({
  id,
  wheel,
  actions,
  colors,
}: {
  id: number | null;
  wheel: WheelInput | null;
  actions: { id: number; name: string }[];
  colors: string[];
}) {
  const [name, setName] = useState(wheel?.name ?? '');
  const [source, setSource] = useState<WheelInput['source']>(wheel?.source ?? 'entries');
  const [actionId, setActionId] = useState(wheel?.actionId ?? null);
  const [rows, setRows] = useState<Row[]>(() =>
    wheel?.entries.length
      ? wheel.entries.map((e, key) => ({ ...e, key }))
      : [blank(0, colors), blank(1, colors)],
  );
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const prefix = `wheel-${id ?? 'new'}`;

  const change = (key: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const actionSelect = (
    value: number | null,
    onChange: (next: number | null) => void,
    label: string,
    none: string,
  ) => (
    <select
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">{none}</option>
      {actions.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );

  return (
    <form
      className="form-card"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        setSaved(false);
        startTransition(async () => {
          try {
            await saveWheel(id, {
              name,
              source,
              actionId,
              entries: rows.map(({ key: _key, ...entry }) => entry),
            });
            setSaved(true);
            if (id === null) {
              setName('');
              setRows([blank(0, colors), blank(1, colors)]);
            }
          } catch {
            setError('Could not save. Is the name unused, and is every weight a whole number?');
          }
        });
      }}
    >
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${prefix}-name`}>Wheel name</label>
          <input
            id={`${prefix}-name`}
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${prefix}-source`}>Slices</label>
          <select
            id={`${prefix}-source`}
            value={source}
            onChange={(e) => setSource(e.target.value as WheelInput['source'])}
          >
            <option value="entries">My own entries</option>
            <option value="raffle">Everyone who typed !enter</option>
          </select>
        </div>
        <div className="field">
          <span>When it lands, run</span>
          {actionSelect(actionId, setActionId, 'Action for any result', 'nothing')}
        </div>
      </div>

      {source === 'entries' ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>entry</th>
                  <th>weight</th>
                  <th>colour</th>
                  <th>action for this entry</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={row.key}>
                    <td>
                      <input
                        aria-label={`Entry ${i + 1}`}
                        maxLength={MAX_WHEEL_LABEL}
                        value={row.label}
                        onChange={(e) => change(row.key, { label: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`Weight ${i + 1}`}
                        type="number"
                        min={1}
                        max={10000}
                        value={row.weight}
                        onChange={(e) => change(row.key, { weight: Number(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`Colour ${i + 1}`}
                        type="color"
                        value={row.color}
                        onChange={(e) => change(row.key, { color: e.target.value })}
                      />
                    </td>
                    <td>
                      {actionSelect(
                        row.actionId,
                        (next) => change(row.key, { actionId: next }),
                        `Action ${i + 1}`,
                        "the wheel's",
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}
                      >
                        remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length < MAX_WHEEL_ENTRIES ? (
            <button
              type="button"
              className="btn secondary"
              onClick={() =>
                setRows((all) => [...all, blank(Math.max(0, ...all.map((r) => r.key)) + 1, colors)])
              }
            >
              Add entry
            </button>
          ) : null}
        </>
      ) : (
        <p className="page-intro">
          The slices are whoever is in the open raffle, weighted as the raffle weights them.
        </p>
      )}

      <button type="submit" className="btn primary" disabled={pending}>
        {id === null ? 'Create wheel' : 'Save wheel'}
      </button>
      {saved ? <span role="status"> Saved.</span> : null}
      {error ? (
        <div className="callout danger" role="alert">
          <div>{error}</div>
        </div>
      ) : null}
    </form>
  );
}
