import { NextResponse } from 'next/server';
import { localLoginEnabled, verifyLocalLogin } from '@/lib/auth/local';
import { resolveOrigin } from '@/lib/origin';
import { checkLoginRateLimit } from '@/lib/rate-limit';
import { getSession } from '@/lib/session';

export async function POST(req: Request) {
  if (!localLoginEnabled()) return new NextResponse(null, { status: 404 });
  const origin = resolveOrigin(req);

  // Parsed before the rate-limit check because the limiter buckets per-username as well as
  // per-IP — reading the form is cheap, the bcrypt compare below is the expensive part being
  // protected.
  const form = await req.formData();
  const username = String(form.get('username') ?? '');
  const password = String(form.get('password') ?? '');

  if (!checkLoginRateLimit(req, username)) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent('Too many attempts — try again in a few minutes.')}`,
      303,
    );
  }

  const user = await verifyLocalLogin(username, password);
  if (!user) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent('Incorrect username or password.')}`,
      303,
    );
  }

  const session = await getSession();
  session.userId = user.id;
  session.username = user.username;
  await session.save();
  return NextResponse.redirect(`${origin}/`, 303);
}
