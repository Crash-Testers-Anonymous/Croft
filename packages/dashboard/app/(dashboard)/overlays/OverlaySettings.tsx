import { ActionForm } from '@/components/ActionForm';
import { UploadForm } from '@/components/UploadForm';
import { deleteOverlayAsset, saveOverlaySettings } from '@/lib/overlay-settings-actions';
import type { FormField } from '@/lib/overlay-settings-form';

export type Field = FormField & {
  label: string;
  hint?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: string[];
  accept?: string;
};

export interface OverlaySettingsEntry {
  overlay: string;
  schema: Field[];
  values: Record<string, unknown>;
}

export interface OverlayAsset {
  id: number;
  name: string;
  fileName: string;
  kind: string;
  size: number;
}

export function Control({
  id,
  field,
  value,
  assets,
}: {
  id: string;
  field: Field;
  value: unknown;
  assets: OverlayAsset[];
}) {
  const name = field.key;
  switch (field.type) {
    case 'number':
      return (
        <input
          id={id}
          name={name}
          type="number"
          step="any"
          min={field.min}
          max={field.max}
          defaultValue={Number(value)}
        />
      );
    case 'colour':
      return (
        <input
          id={id}
          name={name}
          type="color"
          defaultValue={String(value)}
          style={{ width: 72, height: 36, padding: 2 }}
        />
      );
    case 'switch':
      return (
        <input
          id={id}
          name={name}
          type="checkbox"
          defaultChecked={value === true}
          style={{ width: 'auto', alignSelf: 'flex-start' }}
        />
      );
    case 'list':
      return (
        <textarea
          id={id}
          name={name}
          rows={3}
          defaultValue={Array.isArray(value) ? value.join('\n') : ''}
          placeholder="one per line"
        />
      );
    case 'choice':
      return (
        <select id={id} name={name} defaultValue={String(value)}>
          {field.options?.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    case 'file':
      return (
        <select id={id} name={name} defaultValue={String(value)}>
          <option value="">none</option>
          {assets
            .filter((a) => a.kind === field.accept)
            .map((a) => (
              <option key={a.id} value={a.fileName}>
                {a.name}
              </option>
            ))}
        </select>
      );
    default:
      return (
        <input
          id={id}
          name={name}
          maxLength={field.maxLength ?? 500}
          defaultValue={String(value)}
        />
      );
  }
}

export function OverlaySettingsSection({
  overlays,
  assets,
}: {
  overlays: OverlaySettingsEntry[];
  assets: OverlayAsset[];
}) {
  return (
    <>
      {overlays.map((o) => (
        <div className="section" key={o.overlay}>
          <div className="section-head">
            <h2>{o.overlay === 'theme' ? 'Colours and graphics' : `${o.overlay} settings`}</h2>
            <span className="meta">
              {o.overlay === 'theme'
                ? 'open overlays load again when you save'
                : 'saved changes reach open overlays at once; a URL parameter of the same name wins'}
            </span>
          </div>
          <ActionForm action={saveOverlaySettings.bind(null, o.overlay)} className="form-card">
            {o.schema.map((field) => {
              const id = `os_${o.overlay}_${field.key}`;
              return (
                <div className="field" key={field.key}>
                  <label htmlFor={id}>{field.label}</label>
                  <Control id={id} field={field} value={o.values[field.key]} assets={assets} />
                  {field.hint ? <div className="hint">{field.hint}</div> : null}
                </div>
              );
            })}
            <button type="submit" className="btn primary">
              Save
            </button>
          </ActionForm>
        </div>
      ))}

      <div className="section">
        <div className="section-head">
          <h2>Files</h2>
          <span className="meta">images and sounds up to 10MB, video up to 50MB</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>name</th>
                <th>kind</th>
                <th>size</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.id}>
                  <td>{a.name}</td>
                  <td className="mono">{a.kind}</td>
                  <td className="mono">{Math.ceil(a.size / 1024)} KB</td>
                  <td>
                    <ActionForm action={deleteOverlayAsset.bind(null, a.id)}>
                      <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
                        Delete
                      </button>
                    </ActionForm>
                  </td>
                </tr>
              ))}
              {assets.length === 0 ? (
                <tr>
                  <td colSpan={4} className="empty-note">
                    No files uploaded yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <UploadForm kind="asset" className="form-card">
          <div className="field">
            <label htmlFor="asset_file">Add a file</label>
            <input
              id="asset_file"
              name="file"
              type="file"
              required
              accept=".png,.jpg,.jpeg,.gif,.webp,.mp3,.wav,.ogg,.mp4,.webm"
            />
          </div>
          <button type="submit" className="btn primary">
            Upload
          </button>
        </UploadForm>
      </div>
    </>
  );
}
