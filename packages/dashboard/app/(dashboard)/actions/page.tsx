import Link from 'next/link';
import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { Toggle } from '@/components/Toggle';
import { createAction, toggleAction } from '@/lib/actions-core';
import { CoreApiError, core } from '@/lib/core';

interface ActionRow {
  id: number;
  name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export default async function ActionsPage() {
  let actions: ActionRow[] = [];
  let error: string | null = null;
  try {
    actions = await core.get<ActionRow[]>('/actions');
  } catch (err) {
    error =
      err instanceof CoreApiError
        ? `Core returned ${err.status}: ${err.message}`
        : 'Could not reach the core service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation</div>
          <h1>Actions</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Each action is a trigger — an event, a redemption, or a schedule — wired to a chain of
          steps.
        </p>

        {error ? (
          <div className="callout danger">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
            <div>
              <b>{error}</b> Actions live in the core service — start it to manage triggers.
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>New action</h2>
          </div>
          <ActionForm
            action={createAction}
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}
          >
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="name">Name</label>
              <input
                id="name"
                name="name"
                required
                placeholder="e.g. hype train → shoutout raiders"
              />
            </div>
            <button type="submit" className="btn primary">
              Create
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>All actions</h2>
            <span className="meta">{actions.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>updated</th>
                  <th>status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {actions.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/actions/${a.id}`} style={{ fontWeight: 650 }}>
                        {a.name}
                      </Link>
                    </td>
                    <td className="mono">
                      <LocalTime value={a.updatedAt} />
                    </td>
                    <td>
                      <Toggle
                        id={a.id}
                        defaultOn={a.enabled}
                        action={toggleAction}
                        label={`Toggle ${a.name}`}
                      />
                    </td>
                    <td>
                      <Link href={`/actions/${a.id}`} className="link-btn">
                        Configure →
                      </Link>
                    </td>
                  </tr>
                ))}
                {actions.length === 0 && !error ? (
                  <tr>
                    <td colSpan={4} className="empty-note">
                      No actions yet — create one above.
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
