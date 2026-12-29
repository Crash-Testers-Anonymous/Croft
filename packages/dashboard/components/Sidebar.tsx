'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

export interface NavItem {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
  count?: string;
  off?: boolean;
  /** A page that is not part of the app (the docs website). */
  newTab?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

const ICONS = {
  overview: <path d="M3 3h7v9H3V3zm11 0h7v5h-7V3zm0 9h7v9h-7v-9zM3 16h7v5H3v-5z" />,
  actions: <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z" />,
  commands: (
    <>
      <path d="M4 4h16v12H8l-4 4V4Z" />
      <path d="M8 9h8M8 12.5h5" />
    </>
  ),
  variables: <path d="M7 4 3 12l4 8M17 4l4 8-4 8M14 4l-4 16" />,
  timers: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l3 2M9 2h6" />
    </>
  ),
  platforms: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z" />
    </>
  ),
  integrations: (
    <>
      <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />
      <rect x="7" y="7" width="10" height="10" rx="2" />
    </>
  ),
  plugins: (
    <>
      <path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8" />
      <circle cx="12" cy="12" r="3.2" />
    </>
  ),
  overlays: (
    <>
      <rect x="3" y="4" width="18" height="14" rx="2" />
      <path d="M8 21h8M12 18v3" />
    </>
  ),
  tts: (
    <>
      <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
      <path d="M17 9a4 4 0 0 1 0 6" />
    </>
  ),
  personas: (
    <>
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5 21c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5" />
    </>
  ),
  rewards: (
    <>
      <path d="M12 3 4 8v8l8 5 8-5V8l-8-5Z" />
      <path d="M12 12v9M4 8l8 4 8-4" />
    </>
  ),
  loyalty: <path d="M4 20V10M12 20V4M20 20v-7" />,
  bingo: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
    </>
  ),
  chatlog: (
    <>
      <path d="M21 12a8 8 0 1 1-3.4-6.5" />
      <path d="M21 4v5h-5" />
    </>
  ),
  analytics: <path d="M4 19V5M4 19h16M8 19v-6M13 19V9M18 19v-4" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.6 1Z" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 20a6 6 0 0 1 12 0M17 8.5a2.6 2.6 0 1 1 0 5.2M21 20a5 5 0 0 0-5.2-5" />
    </>
  ),
};

export function Sidebar({
  groups,
  username,
  role,
  onAir,
  version,
}: {
  groups: NavGroup[];
  username: string;
  role: string;
  onAir: { live: boolean; label: string; sub: string };
  /** `update`: a newer release, for whoever can install it. */
  version: { current: string; update: string | null; url: string };
}) {
  const pathname = usePathname();
  const [theme, setTheme] = useState<'light' | 'dark' | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setTheme((document.documentElement.getAttribute('data-theme') as 'light' | 'dark') || null);
  }, []);

  // Close the drawer whenever the route changes, and on Escape.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname drives re-firing this effect on navigation, even though it isn't read in the body.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setDrawerOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  function toggleTheme() {
    const current =
      theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    setTheme(next);
  }

  const brand = (
    <div className="brand">
      <div className="brand-mark">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
          <path d="M4 12L10 6V10H20V14H10V18L4 12Z" fill="#1c0d05" />
        </svg>
      </div>
      <div className="brand-name">
        croft <span>/ panel</span>
      </div>
    </div>
  );

  const nav = (
    <nav className="groups">
      {groups.map((group) => (
        <div key={group.label}>
          <div className="group-label label">{group.label}</div>
          <div className="navlist">
            {group.items.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`navitem ${active ? 'active' : ''} ${item.off ? 'off' : ''}`}
                  target={item.newTab ? '_blank' : undefined}
                  prefetch={item.newTab ? false : undefined}
                >
                  <svg
                    aria-hidden="true"
                    className="navicon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    {ICONS[item.icon]}
                  </svg>
                  <span className="t">{item.label}</span>
                  {item.count ? <span className="count mono">{item.count}</span> : null}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  const versionLine = (
    <div className="rail-version">
      Croft {version.current}
      {version.update ? (
        <a href={version.url} target="_blank" rel="noreferrer">
          {version.update} is out
        </a>
      ) : null}
    </div>
  );

  const footer = (
    <div className="rail-footer">
      <div className="avatar">{username.slice(0, 2).toUpperCase()}</div>
      <div>
        <div className="who">{username}</div>
        <div className="role">{role}</div>
      </div>
      <button
        type="button"
        className="theme-btn"
        onClick={toggleTheme}
        aria-label="Toggle theme"
        title="Toggle light/dark"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36A5.4 5.4 0 0 1 12 3Z" />
        </svg>
      </button>
      <form action="/api/auth/logout" method="post">
        <button
          type="submit"
          className="theme-btn logout-btn"
          aria-label="Sign out"
          title="Sign out"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
          </svg>
        </button>
      </form>
    </div>
  );

  return (
    <>
      {/* desktop / tablet rail */}
      <aside className="rail">
        {brand}
        <div className="onair">
          <div className="onair-left">
            <span className={`dot ${onAir.live ? 'live' : ''}`} />
            <div>
              <div className="onair-title">{onAir.label}</div>
              <div className="onair-sub">{onAir.sub}</div>
            </div>
          </div>
        </div>
        {nav}
        {versionLine}
        {footer}
      </aside>

      {/* mobile top bar + drawer, shown below the 860px breakpoint */}
      <div className="mobile-topbar">
        <button
          type="button"
          className="mobile-menu-btn"
          aria-label="Open navigation menu"
          aria-expanded={drawerOpen}
          aria-controls="mobile-nav-drawer"
          onClick={() => setDrawerOpen(true)}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <div className="brand-name">
          croft <span>/ panel</span>
        </div>
        <span className={`dot ${onAir.live ? 'live' : ''}`} style={{ marginLeft: 'auto' }} />
      </div>

      {drawerOpen ? (
        <>
          <button
            type="button"
            className="mobile-drawer-backdrop"
            aria-label="Close navigation menu"
            onClick={() => setDrawerOpen(false)}
          />
          <aside id="mobile-nav-drawer" className="rail mobile-drawer">
            <div className="mobile-drawer-head">
              {brand}
              <button
                type="button"
                className="theme-btn"
                aria-label="Close navigation menu"
                onClick={() => setDrawerOpen(false)}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="onair">
              <div className="onair-left">
                <span className={`dot ${onAir.live ? 'live' : ''}`} />
                <div>
                  <div className="onair-title">{onAir.label}</div>
                  <div className="onair-sub">{onAir.sub}</div>
                </div>
              </div>
            </div>
            {nav}
            {versionLine}
            {footer}
          </aside>
        </>
      ) : null}
    </>
  );
}
