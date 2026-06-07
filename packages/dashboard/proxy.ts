import { getIronSession } from 'iron-session';
import { type NextRequest, NextResponse } from 'next/server';

const PUBLIC_PATHS = ['/login', '/api/auth', '/api/health'];

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function proxy(req: NextRequest) {
  if (isPublic(req.nextUrl.pathname)) return NextResponse.next();

  const password = process.env.DASHBOARD_SESSION_SECRET;
  if (!password || password.length < 32) {
    return NextResponse.json(
      { error: 'DASHBOARD_SESSION_SECRET is not configured' },
      { status: 500 },
    );
  }

  const res = NextResponse.next();
  const session = await getIronSession<{ userId?: number }>(req, res, {
    cookieName: 'streamtool_dashboard_session',
    password,
    cookieOptions: { secure: process.env.NODE_ENV === 'production', sameSite: 'lax' },
  });

  if (!session.userId) {
    return NextResponse.redirect(new URL('/login', req.url));
  }
  return res;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
