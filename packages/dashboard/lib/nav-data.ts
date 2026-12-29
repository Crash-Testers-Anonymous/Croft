import { schema } from '@streamtool/db';
import { desc, isNull } from 'drizzle-orm';
import { unstable_cache } from 'next/cache';
import type { NavGroup } from '@/components/Sidebar';
import { db } from '@/lib/db';
import { connectedPlatforms, PLATFORM_COUNT } from './platform-count';

// The sidebar (nav counts + on-air status) is fetched from the dashboard layout on every
// navigation. Wrap the DB-backed lookups in a short-lived cache so hopping between pages
// doesn't re-issue the same handful of queries on every click — a few seconds of staleness
// is an acceptable trade-off for a status readout that isn't safety-critical.
const getOnAirStatusUncached = async () => {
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
};

// Revalidated every 5s: frequent enough that the on-air timer/status still feels live,
// short enough to cut the repeated query load from nav re-renders on every route change.
export const getOnAirStatus = unstable_cache(getOnAirStatusUncached, ['nav-on-air-status'], {
  revalidate: 5,
});

const getNavGroupsUncached = async (): Promise<NavGroup[]> => {
  let actionsCount = '';
  let platformsCount = '';
  let integrationsCount = '';

  try {
    const [actions, platforms, integrations] = await Promise.all([
      db().select({ id: schema.actions.id }).from(schema.actions),
      db()
        .select({
          platform: schema.platformAccounts.platform,
          role: schema.platformAccounts.role,
          connectedAt: schema.platformAccounts.connectedAt,
          username: schema.platformAccounts.username,
        })
        .from(schema.platformAccounts),
      db().select({ enabled: schema.integrations.enabled }).from(schema.integrations),
    ]);
    actionsCount = String(actions.length);
    platformsCount = `${connectedPlatforms(platforms)}/${PLATFORM_COUNT}`;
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
        { href: '/commands', label: 'Commands', icon: 'commands' },
        { href: '/timers', label: 'Timers', icon: 'timers' },
        { href: '/history', label: 'Run History', icon: 'chatlog' },
        { href: '/stream', label: 'Stream title & posts', icon: 'timers' },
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
        { href: '/alerts', label: 'Alerts', icon: 'overlays' },
        { href: '/tts', label: 'TTS / SFX', icon: 'tts' },
        { href: '/pokeball', label: 'Pokeball', icon: 'overlays' },
        { href: '/catch', label: 'Catching Game', icon: 'overlays' },
        { href: '/drop', label: 'Drop Game', icon: 'overlays' },
        { href: '/avatars', label: 'Stream Avatars', icon: 'overlays' },
        { href: '/clips', label: 'Clips (BRB)', icon: 'overlays' },
        { href: '/personas', label: 'AI Personas', icon: 'personas' },
        { href: '/subathon', label: 'Subathon', icon: 'timers' },
        { href: '/goals', label: 'Goals', icon: 'loyalty' },
        { href: '/look', label: 'Your look', icon: 'overlays' },
        { href: '/screens', label: 'Stream screens', icon: 'overlays' },
        { href: '/highlight', label: 'Highlight & Q&A', icon: 'chatlog' },
        { href: '/badges', label: 'Chat Badges', icon: 'rewards' },
        { href: '/toys', label: 'Screen Toys', icon: 'overlays' },
        { href: '/captions', label: 'Captions', icon: 'tts' },
        { href: '/voice', label: 'Voice Triggers', icon: 'tts' },
        { href: '/lights', label: 'Room Lights', icon: 'integrations' },
        { href: '/now-playing', label: 'Now Playing', icon: 'overlays' },
      ],
    },
    {
      label: 'Community',
      items: [
        { href: '/rewards', label: 'Rewards Store', icon: 'rewards' },
        { href: '/viewers', label: 'Check-in & Ranks', icon: 'loyalty' },
        { href: '/loyalty', label: 'Loyalty', icon: 'loyalty' },
        { href: '/counters', label: 'Counters', icon: 'loyalty' },
        { href: '/bingo', label: 'Bingo', icon: 'bingo' },
        { href: '/games', label: 'Points Games', icon: 'bingo' },
        { href: '/wheel', label: 'Prize Wheel', icon: 'rewards' },
        { href: '/raffles', label: 'Raffles', icon: 'rewards' },
        { href: '/queue', label: 'Game Queue', icon: 'rewards' },
        { href: '/game-effects', label: 'Game Effects', icon: 'actions' },
        { href: '/polls', label: 'Polls', icon: 'analytics' },
        { href: '/raffle-poll-history', label: 'Raffle / Poll History', icon: 'chatlog' },
        { href: '/automod', label: 'Auto-Moderation', icon: 'settings' },
        { href: '/chatlog', label: 'Chat Log', icon: 'chatlog' },
        { href: '/analytics', label: 'Analytics / Recap', icon: 'analytics' },
        // --- Twitch tools ---
        { href: '/raid-out', label: 'Raid Out', icon: 'platforms' },
        { href: '/ad-breaks', label: 'Ad Breaks', icon: 'timers' },
        { href: '/panic', label: 'Panic Button', icon: 'settings' },
        { href: '/temp-vip', label: 'Temporary VIP', icon: 'loyalty' },
      ],
    },
    {
      label: 'System',
      items: [
        { href: '/settings', label: 'Settings', icon: 'settings' },
        { href: '/docs/index.html', label: 'Docs', icon: 'chatlog', newTab: true },
        // The AGPL: people who use Croft can get its source. Point it at yours if you change Croft.
        {
          href: 'https://github.com/Crash-Testers-Anonymous/Croft',
          label: 'Source',
          icon: 'chatlog',
          newTab: true,
        },
      ],
    },
  ];
};

// Revalidated every 15s — nav counts change only when an action/platform/integration is
// added or toggled elsewhere, so a brief staleness window is unnoticeable in practice.
export const getNavGroups = unstable_cache(getNavGroupsUncached, ['nav-groups'], {
  revalidate: 15,
});
