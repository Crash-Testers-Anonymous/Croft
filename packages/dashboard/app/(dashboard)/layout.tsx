import type { ReactNode } from 'react';
import { Sidebar } from '@/components/Sidebar';
import { getNavGroups, getOnAirStatus } from '@/lib/nav-data';
import { getSession } from '@/lib/session';

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const [session, groups, onAir] = await Promise.all([
    getSession(),
    getNavGroups(),
    getOnAirStatus(),
  ]);

  return (
    <div className="shell">
      <Sidebar groups={groups} username={session.username ?? 'you'} onAir={onAir} />
      <main>{children}</main>
    </div>
  );
}
