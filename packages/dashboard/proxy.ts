import { getIronSession } from 'iron-session';
import { type NextRequest, NextResponse } from 'next/server';
import { OUTSIDE_HEADER, passOnTo } from '@/lib/pass-on';
import { resolveSessionPassword } from '@/lib/session-secret';

/** /api/mcp has a token of its own. */
const PUBLIC_PATHS = ['/login', '/api/auth', '/api/health', '/api/mcp'];

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function buildCsp(nonce: string) {
  const isDev = process.env.NODE_ENV !== 'production';
  return [
    "default-src 'self'",
    // React/Next dev mode uses eval() for its debug stack-frame reconstruction — never in
    // production builds, so only relax script-src for it outside production.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    // Next injects styles inline; style-src has no nonce mechanism for style attributes.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/** The docs website (docs/, built into public/docs) is plain files: no nonce, no inline script. */
const DOCS_CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function applySecurityHeaders(headers: Headers, nonce: string, path = '') {
  headers.set('Content-Security-Policy', path.startsWith('/docs/') ? DOCS_CSP : buildCsp(nonce));
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set(
    'Permissions-Policy',
    // Only the pages that listen, and only for our own origin.
    `camera=(), microphone=${path === '/captions' || path === '/voice' ? '(self)' : '()'}, geolocation=(), payment=(), usb=(), interest-cohort=()`,
  );
}

export async function proxy(req: NextRequest) {
  // First, and without a login: OBS and viewers have none. The services check for themselves.
  const service = passOnTo(req.nextUrl);
  if (service) {
    const headers = new Headers(req.headers);
    headers.set(OUTSIDE_HEADER, '1');
    return NextResponse.rewrite(service, { request: { headers } });
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-nonce', nonce);

  if (isPublic(req.nextUrl.pathname)) {
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    applySecurityHeaders(res.headers, nonce);
    return res;
  }

  let password: string;
  try {
    password = resolveSessionPassword();
  } catch {
    const res = NextResponse.json(
      { error: 'DASHBOARD_SESSION_SECRET is not configured' },
      { status: 500 },
    );
    applySecurityHeaders(res.headers, nonce);
    return res;
  }

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  const session = await getIronSession<{ userId?: number }>(req, res, {
    cookieName: 'streamtool_dashboard_session',
    password,
    cookieOptions: { secure: process.env.NODE_ENV === 'production', sameSite: 'lax' },
  });

  if (!session.userId) {
    const redirectRes = NextResponse.redirect(new URL('/login', req.url));
    applySecurityHeaders(redirectRes.headers, nonce);
    return redirectRes;
  }

  applySecurityHeaders(res.headers, nonce, req.nextUrl.pathname);
  return res;
}

export const config = {
  // Not the uploads: they are larger than proxyClientMaxBodySize, and check the session themselves.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/uploads/).*)'],
};
