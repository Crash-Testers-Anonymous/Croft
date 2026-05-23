import { schema } from '@streamtool/db';
import { desc, eq, isNull } from 'drizzle-orm';
import type { NavGroup } from '@/components/Sidebar';
import { db } from '@/lib/db';

export async function getOnAirStatus() {
  try {
    const [session] = await db()
      .select()
      .from(schema.streamSessions)
      .where(isNull(schema.streamSessions.endedAt))
      .orderBy(desc(schema.streamSessions.startedAt))
      .limit(1);
    if (!session) return { live: false, label: 'OFFLINE', sub: 'no active session' };
    const elapsedMs = Date.now() - session.startedAt.getTime();
    const h = Math.floor(elapsedMs / 3_600_000);
    const m = Math.floor((elapsedMs % 3_600_000) / 60_000);
    const s = Math.floor((elapsedMs % 60_000) / 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
      live: true,
      label: `ON AIR · ${pad(h)}:${pad(m)}:${pad(s)}`,
      sub: `${session.peakViewers ?? 0} peak viewers · ${session.platform}`,
    };
  } catch {
    return { live: false, label: 'UNKNOWN', sub: 'core/db unreachable' };
  }
}

export async function getNavGroups(): Promise<NavGroup[]> {
  let actionsCount = '';
  let platformsCount = '';
  let integrationsCount = '';

  try {
    const [actions, platforms, integrations] = await Promise.all([
      db().select({ id: schema.actions.id }).from(schema.actions),
      db()
        .select({ id: schema.platformAccounts.id })
        .from(schema.platformAccounts)
        .where(eq(schema.platformAccounts.role, 'streamer')),
      db().select({ enabled: schema.integrations.enabled }).from(schema.integrations),
    ]);
    actionsCount = String(actions.length);
    platformsCount = `${platforms.length}/3`;
    integrationsCount = `${integrations.filter((i) => i.enabled).length}/${integrations.length}`;
  } catch {
    // core/db unreachable — nav renders without counts rather than failing the whole shell
  }

  return [
    {
      label: 'Automation',
      items: [
        { href: '/', label: 'Overview', icon: 'overview' },
        { href: '/actions', label: 'Actions', icon: 'actions', count: actionsCount || undefined },
        { href: '/variables', label: 'Variables', icon: 'variables' },
      ],
    },
    {
      label: 'Connections',
      items: [
        {
          href: '/platforms',
          label: 'Platforms',
          icon: 'platforms',
          count: platformsCount || undefined,
        },
        {
          href: '/integrations',
          label: 'Integrations',
          icon: 'integrations',
          count: integrationsCount || undefined,
        },
        { href: '/plugins', label: 'Plugins', icon: 'plugins' },
      ],
    },
    {
      label: 'Content',
      items: [
        { href: '/overlays', label: 'Overlays', icon: 'overlays' },
        { href: '/tts', label: 'TTS / SFX', icon: 'tts' },
        { href: '/personas', label: 'AI Personas', icon: 'personas' },
      ],
    },
    {
      label: 'Community',
      items: [
        { href: '/rewards', label: 'Rewards Store', icon: 'rewards' },
        { href: '/loyalty', label: 'Loyalty', icon: 'loyalty' },
        { href: '/chatlog', label: 'Chat Log', icon: 'chatlog' },
        { href: '/analytics', label: 'Analytics / Recap', icon: 'analytics' },
      ],
    },
    {
      label: 'System',
      items: [{ href: '/settings', label: 'Settings', icon: 'settings' }],
    },
  ];
}
