import { redirect } from 'next/navigation';
import { ActionForm } from '@/components/ActionForm';
import { createFirstOwner, hasAnyUser, localLoginEnabled } from '@/lib/auth/local';
import { oidcEnabled } from '@/lib/auth/oidc';
import { loginProviderAvailable } from '@/lib/auth/platform-oauth-login';
import { getSession } from '@/lib/session';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await getSession();
  if (session.userId) redirect('/');

  const { error: queryError } = await searchParams;
  let error = queryError;
  const localLogin = localLoginEnabled();
  let needsSetup = false;
  let twitchAvailable = false;
  let youtubeAvailable = false;

  try {
    // OIDC-only installs have no first-owner form: the first SSO login becomes owner.
    needsSetup = localLogin && !(await hasAnyUser());
  } catch {
    error = error ?? 'Database unreachable — check DATABASE_URL and that Postgres is running.';
  }

  // Failures here (e.g. a misconfigured/rotated SECRETS_KEY breaking decryption of a stored
  // OAuth client secret) are unrelated to DB connectivity — just hide that provider's button
  // rather than misreporting the database as down.
  [twitchAvailable, youtubeAvailable] = await Promise.all([
    loginProviderAvailable('twitch').catch(() => false),
    loginProviderAvailable('youtube').catch(() => false),
  ]);

  async function setupAction(formData: FormData) {
    'use server';
    const username = String(formData.get('username') ?? '');
    const password = String(formData.get('password') ?? '');
    const user = await createFirstOwner(username, password);
    const s = await getSession();
    s.userId = user.id;
    s.username = user.username;
    await s.save();
    redirect('/');
  }

  return (
    <div className="login-shell">
      <div className="login-card">
        <div className="login-brand">
          <div className="brand-mark">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
              <path d="M4 12L10 6V10H20V14H10V18L4 12Z" fill="#1c0d05" />
            </svg>
          </div>
          <div className="brand-name">
            streamtool <span>/ panel</span>
          </div>
        </div>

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
            <div>{error}</div>
          </div>
        ) : null}

        {needsSetup ? (
          <>
            <p className="page-intro" style={{ margin: '0 0 16px' }}>
              No account exists yet — create the first admin login for this install.
            </p>
            <ActionForm action={setupAction}>
              <div className="field">
                <label htmlFor="username">Username</label>
                <input id="username" name="username" required />
              </div>
              <div className="field">
                <label htmlFor="password">Password</label>
                <input id="password" name="password" type="password" required minLength={8} />
              </div>
              <button
                type="submit"
                className="btn primary"
                style={{ width: '100%', justifyContent: 'center' }}
              >
                Create admin account
              </button>
            </ActionForm>
          </>
        ) : (
          <>
            {localLogin && (
              <form action="/api/auth/local" method="post">
                <div className="field">
                  <label htmlFor="username">Username</label>
                  <input id="username" name="username" required />
                </div>
                <div className="field">
                  <label htmlFor="password">Password</label>
                  <input id="password" name="password" type="password" required />
                </div>
                <button
                  type="submit"
                  className="btn primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                >
                  Sign in
                </button>
              </form>
            )}

            {localLogin && (twitchAvailable || youtubeAvailable || oidcEnabled()) && (
              <div className="login-divider">or continue with</div>
            )}
            {twitchAvailable && (
              <a className="btn sso-btn" href="/api/auth/twitch/start">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <path d="M4 3h16v11l-4 4h-4l-3 3v-3H4V3Z" />
                  <path d="M14 8v4M9 8v4" />
                </svg>
                Twitch
              </a>
            )}
            {youtubeAvailable && (
              <a className="btn sso-btn" href="/api/auth/youtube/start">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <path d="M16 3a5 5 0 0 0 5 5v3a8 8 0 0 1-5-1.7V16a6 6 0 1 1-6-6c.3 0 .7 0 1 .1v3.1a3 3 0 1 0 2 2.8V3h3Z" />
                </svg>
                YouTube
              </a>
            )}
            {oidcEnabled() && (
              <a className="btn sso-btn" href="/api/auth/oidc/start">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 3" />
                </svg>
                Single sign-on
              </a>
            )}
            {!twitchAvailable && !youtubeAvailable && (
              <p className="hint" style={{ marginTop: 14 }}>
                Twitch/YouTube sign-in appears once you connect that platform&apos;s OAuth app on
                the Platforms page.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
