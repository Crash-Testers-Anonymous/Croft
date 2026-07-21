import { schema } from '@streamtool/db';
import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { getCurrentUserRole } from '@/lib/authz';
import { getDashboardSettings } from '@/lib/dashboard-settings';
import { db } from '@/lib/db';
import { createUser, deleteUser, saveLoginToggles, updateUserRole } from '@/lib/users-actions';

const ROLE_OPTIONS = ['editor', 'mod', 'viewer', 'noaccess'] as const;

export default async function UsersPage() {
  // Page-level gate is a UX nicety, not the real one — every action in users-actions.ts
  // independently re-checks role via requireExactRoles(['owner']) regardless of what rendered.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner') redirect('/');

  let users: (typeof schema.users.$inferSelect)[] = [];
  let settings: Record<string, unknown> = {};
  let error: string | null = null;
  try {
    [users, settings] = await Promise.all([
      db().select().from(schema.users).orderBy(schema.users.id),
      getDashboardSettings(),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Database unreachable';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / system</div>
          <h1>Users</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Owner-only. Everyone who signs in gets a role — <b>editor</b> can configure everything
          except users/settings, <b>mod</b> handles day-to-day chat ops (commands, rewards,
          loyalty), <b>viewer</b> is read-only, and <b>noaccess</b> (the default for any
          newly-created account) can&apos;t see the dashboard at all until promoted here.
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
            <h2>Accounts</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Login method(s)</th>
                  <th>Role</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const methods = [
                    user.passwordHash ? 'local' : null,
                    user.twitchUserId ? 'twitch' : null,
                    user.youtubeUserId ? 'youtube' : null,
                    user.keycloakSub ? 'keycloak' : null,
                  ]
                    .filter(Boolean)
                    .join(', ');
                  return (
                    <tr key={user.id}>
                      <td>{user.username}</td>
                      <td>{methods || '—'}</td>
                      <td>
                        {user.role === 'owner' ? (
                          'owner'
                        ) : (
                          <form
                            action={async (formData: FormData) => {
                              'use server';
                              await updateUserRole(user.id, String(formData.get('role')));
                            }}
                          >
                            <select
                              name="role"
                              defaultValue={user.role}
                              onChange={(e) => e.currentTarget.form?.requestSubmit()}
                            >
                              {ROLE_OPTIONS.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          </form>
                        )}
                      </td>
                      <td>
                        {user.role !== 'owner' ? (
                          <form
                            action={async () => {
                              'use server';
                              await deleteUser(user.id);
                            }}
                          >
                            <button type="submit" className="btn danger">
                              Remove
                            </button>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Create a local account</h2>
          </div>
          <ActionForm action={createUser} className="form-card">
            <div className="field-row">
              <div className="field">
                <label htmlFor="username">Username</label>
                <input id="username" name="username" required />
              </div>
              <div className="field">
                <label htmlFor="password">Password</label>
                <input id="password" name="password" type="password" required minLength={8} />
              </div>
              <div className="field">
                <label htmlFor="role">Role</label>
                <select id="role" name="role" defaultValue="viewer">
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button type="submit" className="btn primary">
              Create account
            </button>
          </ActionForm>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Platform sign-in</h2>
          </div>
          <p className="hint">
            Keycloak isn&apos;t included here — it&apos;s a trusted, self-hosted IdP you already
            control access to directly (client/realm registration in Keycloak itself), so gating it
            a second time here would be redundant.
          </p>
          <ActionForm action={saveLoginToggles} className="form-card">
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox-toggle"
                  name="allowNewTwitchLogins"
                  defaultChecked={settings.allowNewTwitchLogins !== false}
                />
                Allow new accounts via Twitch login
              </label>
            </div>
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  className="checkbox-toggle"
                  name="allowNewYoutubeLogins"
                  defaultChecked={settings.allowNewYoutubeLogins !== false}
                />
                Allow new accounts via YouTube login
              </label>
            </div>
            <button type="submit" className="btn primary">
              Save
            </button>
          </ActionForm>
        </div>
      </div>
    </>
  );
}
