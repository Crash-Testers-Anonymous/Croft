import { ActionForm } from '@/components/ActionForm';
import { LocalTime } from '@/components/LocalTime';
import { core } from '@/lib/core';
import { deleteVariable, setVariable } from '@/lib/variables-actions';

interface VariableRow {
  id: number;
  scope: 'global' | 'user';
  key: string;
  userId: string | null;
  value: unknown;
  updatedAt: string;
}

export default async function VariablesPage() {
  let variables: VariableRow[] = [];
  let error: string | null = null;
  try {
    variables = await core.get<VariableRow[]>('/variables');
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the core service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / automation</div>
          <h1>Variables</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Global and per-user state actions can read and write via the variable.get/variable.set
          steps.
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
            <h2>Set a variable</h2>
          </div>
          <ActionForm action={setVariable} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="f1_Scope">Scope</label>
                <select id="f1_Scope" name="scope" defaultValue="global">
                  <option value="global">global</option>
                  <option value="user">user</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f2_Key">Key</label>
                <input id="f2_Key" name="key" required placeholder="hype_level" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="f3_User">User ID (only for scope=user)</label>
              <input id="f3_User" name="userId" placeholder="platform-specific user id" />
            </div>
            <div className="field">
              <label htmlFor="f4_Value">Value</label>
              <textarea
                id="f4_Value"
                name="value"
                rows={3}
                className="mono"
                placeholder='"a string", 42, or {"nested":"json"}'
              />
            </div>
            <button type="submit" className="btn primary">
              Save
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>All variables</h2>
            <span className="meta">{variables.length} total</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>scope</th>
                  <th>key</th>
                  <th>user</th>
                  <th>value</th>
                  <th>updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {variables.map((v) => (
                  <tr key={v.id}>
                    <td className="mono">{v.scope}</td>
                    <td>{v.key}</td>
                    <td className="mono">{v.userId ?? '—'}</td>
                    <td className="mono">{JSON.stringify(v.value)}</td>
                    <td className="mono">
                      <LocalTime value={v.updatedAt} />
                    </td>
                    <td>
                      <ActionForm action={deleteVariable.bind(null, v.id)}>
                        <button
                          type="submit"
                          className="link-btn"
                          style={{ color: 'var(--danger)' }}
                        >
                          Delete
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
                {variables.length === 0 && !error ? (
                  <tr>
                    <td colSpan={6} className="empty-note">
                      No variables set yet.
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
