import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { Sidebar } from '@/components/Sidebar';
import { getCurrentUserRole } from '@/lib/authz';
import { getNavGroups, getOnAirStatus } from '@/lib/nav-data';
import { getSession } from '@/lib/session';
import { RELEASES_URL, versionStatus } from '@/lib/version';

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const [session, current, groups, onAir] = await Promise.all([
    getSession(),
    getCurrentUserRole(),
    getNavGroups(),
    getOnAirStatus(),
  ]);

  if (!session.userId) redirect('/login');

  // Session cookie is valid but the account it points at is either gone or explicitly not yet
  // approved — render a minimal shell instead of the sidebar/pages. Every server action
  // independently re-checks role regardless (see lib/authz.ts), this is just the UX for someone
  // who shouldn't be shown a dashboard full of buttons they can't use.
  if (!current || current.role === 'noaccess') {
    return (
      <div className="shell">
        <main style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="callout" style={{ maxWidth: 420 }}>
            <div>
              <b>Your account is pending approval.</b>
              <p style={{ margin: '8px 0 0' }}>
                An existing owner needs to grant you access on the Users page before you can use the
                dashboard.
              </p>
              <form action="/api/auth/logout" method="post" style={{ marginTop: 12 }}>
                <button type="submit" className="btn">
                  Sign out
                </button>
              </form>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const version = versionStatus();
  const navGroups =
    current.role === 'owner'
      ? [
          ...groups.slice(0, -1),
          {
            ...groups[groups.length - 1],
            items: [
              ...groups[groups.length - 1].items,
              { href: '/users', label: 'Users', icon: 'users' as const },
              { href: '/ai-access', label: 'AI Access', icon: 'personas' as const },
            ],
          },
        ]
      : groups;

  return (
    <div className="shell">
      <Sidebar
        groups={navGroups}
        username={session.username ?? 'you'}
        role={current.role}
        onAir={onAir}
        version={{
          current: version.current,
          update: current.role === 'owner' ? version.update : null,
          url: `${RELEASES_URL}/tag/${version.update}`,
        }}
      />
      <main>{children}</main>
    </div>
  );
}
