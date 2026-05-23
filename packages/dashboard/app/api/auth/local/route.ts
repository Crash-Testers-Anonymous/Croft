import { NextResponse } from 'next/server';
import { verifyLocalLogin } from '@/lib/auth/local';
import { checkLoginRateLimit } from '@/lib/rate-limit';
import { getSession } from '@/lib/session';

export async function POST(req: Request) {
  const origin = new URL(req.url).origin;

  if (!checkLoginRateLimit(req)) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent('Too many attempts — try again in a few minutes.')}`,
      303,
    );
  }

  const form = await req.formData();
  const username = String(form.get('username') ?? '');
  const password = String(form.get('password') ?? '');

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
